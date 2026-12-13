---
type: structure-outline
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b5752a39c5d7f975c9c956146954e070115b1bbd"
---

# Implementation Outline: Framing Attribution and Conditional Containment (`v14`)

This outline breaks the settled Workbench `v14` framing attribution and conditional-containment design into four independently verifiable phases. It isolates legacy framing validators with an acyclic dependency direction, widens the persisted request contract while keeping `framingRevisions.eventBasis` unchanged, removes server-side `If`-prefix mutation on `v14` while propagating structured conditions through Start, `Sources`, and UI read projections, replaces `v13` directly with `v14` (`research-methods-v4`) alongside full native regressions, and wires per-question semantic criteria into automated `v3` qualification review.

## Desired End State

New Workbench conversations run on `v14` (`WORKBENCH_FRAMING_ATTRIBUTION_VERSION = 14`, `research-methods-v4`). On every full `open` framing write, Workbench explicitly partitions all questions across `commonQuestionIds` and `conditions[]` (`questionIds`, `hypothesis`, `basis: { kind: "public", references }`), which is retained as submitted in `agentOperationRequests.input` and unfolded at write time into existing per-question `framingRevisions.eventBasis.conditions` storage without mutating `question.text` or adding new branches to `framingEventBasis` in `convex/schema.ts`. Structured conditions propagate cleanly to `Sources` initial needs, `researchPlanQuestions.prompt`, the Sources model framing projection, the Sources workspace, and the Start/fixed-program UI while the framing editor stays bound to clean `question.text`. Legacy framing validators live in `convex/domain/framingLegacyContracts.ts`, `v13` is directly replaced by `v14` (without restoring `v12`), and deterministic regressions verify attribution, partition integrity, dual refusal diagnostics, exact replay, direct analyst edits, Start handoff, published replies, and automated `v3` reviewer expectation delivery.

## Implementation Overview

- [x] Phase 1: Isolate legacy framing contracts and implement the `v14` request/write boundary
- [x] Phase 2: Propagate structured question conditions through Start, `Sources`, and read UI surfaces
- [x] Phase 3: Replace Workbench `v13` with `v14`, publish `research-methods-v4`, sync Pi profiles, and run native `v14` regressions
- [x] Phase 4: Wire per-question semantic criteria into automated `v3` review, sync `context/TECH.md`, and run aggregate verification

## Phase 1: Isolate legacy framing contracts and implement the `v14` request/write boundary ✅

This phase establishes the acyclic contract split, widens the persisted request union (`framingEventBasisInput`) without changing the stored revision union (`framingEventBasis`), and implements `v14` open-basis validation, unfolding, and round-trip handling before activating `v14` in the agent registry.

### Change Outline

```text
convex/domain/
├── framingLegacyContracts.ts   # NEW: historical lookupRequestId/readIds and v10-v11 per-question documentary input validators (leaf module, no import from framingContracts.ts)
├── framingContracts.ts         # Imports framingLegacyContracts.ts (one-way, acyclic); defines WORKBENCH_FRAMING_ATTRIBUTION_VERSION = 14, v14 open input validators, widened framingEventBasisInput (request union), unchanged framingEventBasis (revision union)
├── framingProvenance.ts        # v14 partition validation, group-level fresh passage check before unfolding into per-question stored conditions, activityExcerpt carry-forward, unmutated question.text on v14
├── framingCore.ts              # Resolve omitted eventBasis and minimal { kind: "open" } against raw request BEFORE substituting currentRevision.eventBasis; enforce v14 shape at write boundary
└── workbenchContracts.ts       # v14 initial/established adjust_framing tool validators; v14 capability predicates
```

Request vs revision contract separation (`convex/domain/framingContracts.ts`, `convex/domain/workbenchContracts.ts`):

```ts
// One-way import: framingContracts.ts -> framingLegacyContracts.ts (no circular imports).
export const WORKBENCH_FRAMING_ATTRIBUTION_VERSION = 14;

export const attributedOpenCondition = v.object({
    questionIds: v.array(v.string()),
    hypothesis: v.string(),
    basis: adoptedDocumentaryBasis, // { kind: "public", references: string[] } only
});

export const attributedOpenEventInput = openFramingActivity.extend({
    commonQuestionIds: v.optional(v.array(v.string())),
    conditions: v.optional(v.array(attributedOpenCondition)),
});

// framingEventBasisInput (used by agentOperationRequests.input via workbenchContracts.ts:136,455 and tableValidators.ts:500)
// is widened to include attributedOpenEventInput while preserving all historical request shapes.
// framingEventBasis (used by framingRevisions.eventBasis in convex/schema.ts:348) remains unchanged (per-question storage only).
```

Omitted-basis, minimal round-trip, and group-validation order (`convex/domain/framingCore.ts`, `convex/domain/framingProvenance.ts`):

```text
prepareWorkbenchFraming (v14):
  1. Inspect RAW request.input.eventBasis BEFORE any substitution from currentRevision:
     - If omitted OR ({ kind: "open" } with activityExcerpt, commonQuestionIds, and conditions all undefined):
       - Require established scope, currentRevision.eventBasis?.kind === "open", and identical content (including rationales).
       - Inherit currentRevision.eventBasis unchanged (never route stored per-question conditions through the v14 grouped input validator).
       - Otherwise refuse with framing_open_preserve_program / framing_event_basis_invalid.
  2. For a full v14 open write:
     - Require both commonQuestionIds and conditions arrays (conditions: [] is valid when all questions are common).
     - Anchor handling: if established scope is unchanged and activityExcerpt is omitted, require nonblank previous.activityExcerpt and carry it forward; otherwise (including an established scope created via framing.save with no eventBasis) require a fresh verbatim activityExcerpt present in the active analyst message and in content.scope.
     - Validate partition: every question in content.questions appears in exactly one of commonQuestionIds or one condition's questionIds; reject missing, duplicate, overlapping, or unknown IDs and empty condition questionIds arrays.
     - For each submitted condition group (at index `groupIndex`):
       - Require nonblank hypothesis.
       - Check whether any member questionId needs fresh validation (i.e. not inherited unchanged in scope, question.text, hypothesis, and basis).
       - If any member needs fresh validation, call requireFreshDocumentaryReferences ONCE for the group using path `eventBasis.conditions[${groupIndex}].basis.references` (avoids repeated capture reads and keeps refusal paths aligned with the submitted group index).
     - Unfold groups into per-question stored entries `{ questionId, hypothesis, basis: { kind: "public", references } }` and keep content.questions[].text unmutated (no "If <hypothesis>, " prefixing on v14).
     - Return `{ content, basis: { kind: "open", activityExcerpt, conditions: unfolded } }` before prepareFramingSave computes contentHash.
```

- Because `v14` is not yet registered in `agentCatalog.ts` during Phase 1, keep Phase 1 tests scoped to validator/schema acceptance (verifying `framingEventBasisInput` accepts grouped `v14` payloads while `framingEventBasis` rejects them and accepts unfolded per-question entries), direct unit tests of `prepareProvisionalFraming` / `framingBasisAfterEdit`, and existing historical regressions. Native `v14` mission tests run in Phase 3 once `v14` is registered.

### Validation

#### Automated Verification

- [x] `pnpm convex:check` — confirms backend TypeScript types compile with `framingLegacyContracts.ts` and widened `framingEventBasisInput`.
- [x] `node --experimental-strip-types scripts/check-execution-boundaries.ts` — confirms the extracted module preserves execution-ownership and plain-Convex-module rules with no type cycles.
- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-receipts.test.ts src/__tests__/convex/research-runs/framing.test.ts` — verifies historical framing contracts, direct-edit preservation, and Phase 1 validator behavior.

#### Manual Verification

Inspect `convex/domain/framingContracts.ts` and `convex/domain/framingLegacyContracts.ts` to confirm one-way acyclic imports and that `convex/schema.ts` needs no new stored union branch.

## Phase 2: Propagate structured question conditions through Start, `Sources`, and read UI surfaces ✅

Because `v14` keeps `question.text` as clean unmutated prose, every downstream Start, `Sources`, and read-UI consumer that previously relied on the baked-in `"If <hypothesis>, "` prefix must receive the structured condition from `framing.eventBasis.conditions` without changing the framing editor's binding to `question.text` or breaking historical prefixed revisions.

### Change Outline

```text
Backend Start & Sources propagation:
├── convex/domain/framingProvenance.ts    # Shared helper: framingQuestionCondition(eventBasis, questionId) & formatConditionalQuestion(text, hypothesis) (no-op if text already starts with legacy "If <hypothesis>, ")
├── convex/domain/sources.ts              # initialDocumentaryNeeds(scope, questions, eventBasis?) & initializeSources pass structured condition into need.information (need count unchanged)
├── convex/researchPlanning.ts:74         # researchPlanQuestions.prompt includes structured condition when framing.eventBasis.kind === "open"
├── convex/researchWorkflow.ts:118        # Pass fixed framing eventBasis into research-plan question creation
├── convex/domain/sourcesAgent.ts:563     # Include structured condition on framing questions projected to the Sources model
└── convex/sourcesWorkspace.ts:515        # Project structured condition alongside question text in Sources workspace queries

Frontend read-only display (editor stays bound to clean question.text):
├── src/components/workspace/start/connected-start-workspace.tsx:668  # Project optional condition hypothesis from framing.eventBasis.conditions onto display items
└── src/components/workspace/start/start-screens.tsx:1003,1429        # Render structured condition metadata beside expanded question detail and fixed-program items without mutating editor input value
```

- Keep `documentaryQuestionCapacity` (`convex/domain/sources.ts:330-335`) unchanged (1 `common-context` + 1 per question) and keep `workbenchContext.ts:176` unchanged (already projects `eventBasis` and deduplicated `conditionReferences`).
- Preserve the existing historical handoff assertion (`src/__tests__/convex/execution/workbench-framing-receipts.test.ts:1175`), which checks legacy prefixed need text byte-for-byte (`formatConditionalQuestion` leaves already-prefixed legacy text untouched).
- Add a Start regression test using a seeded clean-text `open` revision with structured `eventBasis.conditions` verifying that: (1) `framingRevisions.content.questions[].text` stays unmutated, (2) `researchPlanQuestions.prompt` carries the condition, (3) `Sources` initial needs and `sourcesAgent` framing projection carry the condition, and (4) `sourcesWorkspace` projects the condition cleanly.

### Validation

#### Automated Verification

- [x] `pnpm typecheck` — confirms both frontend (`start-screens.tsx`, `connected-start-workspace.tsx`) and Convex (`sources.ts`, `researchPlanning.ts`, `sourcesAgent.ts`, `sourcesWorkspace.ts`) compile cleanly.
- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/sources/sources-mission.test.ts src/__tests__/convex/research-runs/framing.test.ts src/__tests__/convex/execution/workbench-framing-receipts.test.ts` — verifies Start handoff, `researchPlanQuestions.prompt`, Sources projections, and preserved historical prefixed handoff.

#### Manual Verification

Verify in `src/components/workspace/start/start-screens.tsx` that editing a conditional question binds the text input to the clean `question.text` while displaying the condition hypothesis beside it as read-only provenance metadata.

## Phase 3: Replace Workbench `v13` with `v14`, publish `research-methods-v4`, sync Pi profiles, and run native `v14` regressions ✅

This phase activates `v14` as the default Workbench definition (replacing `v13` directly, matching commit `45cb67d8`), delivers `research-methods-v4` and aligned refusal feedback on both refusal paths, updates all version-pinned callers and fixtures, regenerates checked-in skill and Pi profile artifacts, and runs the full native `v14` regression suite (`ccc-balanced` recovery, exact replay, direct edits, and Start handoff).

### Change Outline

```text
Workbench v14 activation & skill package:
├── convex/domain/workbenchAgent.ts            # Replace workbenchV13Definition with workbenchV14Definition; select v14 schemas in nativeWorkbenchOperation BEFORE referenced branch; update v14 inline method
├── convex/domain/workbenchContracts.ts        # Update version predicates for v14 (replacing v13)
├── convex/domain/savedMaterialOperations.ts   # Update savedMaterialBinding & supportsScopedDocumentaryExamination for v14 (replacing v13)
├── convex/execution/agentCatalog.ts           # Register workbenchV14Definition in definitions() (replacing v13; do not restore v12)
├── convex/execution/agentAuthorityCatalog.ts  # Set currentVersions.workbench_v1 = 14 and map bindings[14] (replacing 13)
├── agent-skills/workbench-framing/SKILL.md    # Document v14 commonQuestionIds + public-only conditions + clean unmutated question.text
├── agent-skills/workbench-framing/examples/worked-cases.md # Add ambiguous-announcement worked case and analyst-named rumor vs unnamed event distinction
├── scripts/sync-agent-skills.ts               # Update default --package-id to research-methods-v4 (preserving research-methods-v3 bytes in agentSkillPackages.json)
└── convex/integrations/{agentSkillPackages,piInputProfiles,piInputProfileCatalog}.json # Regenerated via repo scripts
```

- **Refusal feedback on actual provider-visible paths (`agentDefinition.ts:399`, `invocationResponseAdoption.ts:849`, `workbenchAgent.ts`)**: Because `modelOperationOutcome` renders `validation` directly when present and only calls `operationDiagnostic(code)` when `validation` is absent — and `invalid_operation_input` is shared across tools — do not overwrite the generic `invalid_operation_input` diagnostic with framing-only copy. Instead, supply framing-specific repair guidance in the nested `validation.expected` / input feedback path for `adjust_framing` (`invalid_operation_input`) and in `prepareProvisionalFraming` business refusals (`framing_event_basis_invalid`), and assert both provider-visible tool results in tests.
- **Inline method (`workbenchAgent.ts`)**: Keep the `v14` inline method explicit about: (1) never falling back to top-level `eventBasis: { kind: "analyst", excerpt: "the latest announcement" }` when the analyst did not name an event, (2) distinguishing analyst-named rumors (top-level `analyst` with explicit uncertainty) from unnamed/competing events (`open` with `commonQuestionIds`, `conditions: []` when no passage is adopted), and (3) keeping `commonQuestionIds` event-agnostic in both text and rationale.
- **Existing tests and setup fixtures to update for `v14` / `research-methods-v4`**:
  - `src/__tests__/setup/workbench.ts:18` (add `14` to `seedWorkbench` definition-version union).
  - `src/__tests__/config/agent-skill-packaging.test.mjs:54` (update hardcoded `research-methods-v3` assertions to `research-methods-v4`).
  - `src/__tests__/convex/execution/workbench-documentary-continuity.test.ts:172` (update active `v13` test calls to `v14` grouped `conditions` + `commonQuestionIds`).
  - `src/__tests__/convex/execution/conversation-capacity.test.ts:304` (update `v13` fixture invocation to `v14`).
  - `src/__tests__/convex/execution/workbench-framing-projection.test.ts:64` (update initial `open` payload to include `commonQuestionIds` + `conditions`, and verify initial/established schema refresh).
  - `src/__tests__/convex/execution/agent-skills.test.ts`, `agent-definition-selection.test.ts`, and `backend-default.test.ts` (assert `14` and `research-methods-v4`, plus verify retired-`v13` behavior: historical `framingRevisions` remain readable while resuming a `v13` conversation returns `definition_version_conflict`).
- **Native `v14` end-to-end regression suite (`src/__tests__/convex/execution/workbench-framing-attribution.test.ts`)**:
  - Drive native `v14` through: (1) a rejected `ccc-balanced`-shaped call with `basis: { kind: "analyst", excerpt: "the latest announcement" }` -> assert `invalid_operation_input` provider-visible tool result with public-basis repair guidance; (2) a business-level refusal (missing/overlapping/unknown `questionIds`, empty condition `questionIds`, stale/empty/duplicate passage reference, or partial payload masquerading as minimal `{ kind: "open" }`) -> assert `framing_event_basis_invalid` / `framing_public_lookup_invalid` with submitted group-index path; (3) a corrected `v14` `open` save with `commonQuestionIds` + multi-question `conditions` (`public` references) -> assert saved `eventBasis` (unfolded per-question, no `commonQuestionIds`), unmutated `question.text`, all rationales, `publicCitations`, code-owned turn confirmation, and published reply; (4) exact native replay -> assert same `requestId`, single revision, identical receipt, grouped fields retained in `agentOperationRequests.input`, and per-question fields in `framingRevisions.eventBasis`; (5) `conditions: []` all-common write, established unchanged-scope `activityExcerpt` carry-forward, scope established via `framing.save` without `eventBasis`, rationale-only Workbench change, `requireContextRead: true`, and later refusal after a successful write; (6) direct analyst edit (`framing.save`) preserving unchanged siblings and dropping only edited questions; and (7) Start handoff forwarding structured conditions to `Sources`.

### Validation

#### Automated Verification

- [x] `pnpm agent-skills:sync && pnpm agent-skills:check` — generates and verifies `research-methods-v4` while preserving `research-methods-v3` bytes.
- [x] `UPDATE_PI_INPUT_PROFILES=1 TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1` — regenerates and verifies `piInputProfiles.json` and `piInputProfileCatalog.json`.
- [x] `pnpm test:protocol` — verifies `agent-skill-packaging.test.mjs` and protocol tests pass with `research-methods-v4`.
- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/convex/execution/workbench-framing-receipts.test.ts src/__tests__/convex/execution/workbench-framing-projection.test.ts src/__tests__/convex/execution/workbench-framing-completion.test.ts src/__tests__/convex/execution/workbench-documentary-continuity.test.ts src/__tests__/convex/execution/agent-skills.test.ts src/__tests__/convex/execution/agent-definition-selection.test.ts src/__tests__/convex/execution/backend-default.test.ts src/__tests__/convex/execution/conversation-capacity.test.ts src/__tests__/convex/execution/framing-citation-policy.test.ts src/__tests__/convex/execution/response-control-retained-framing.test.ts` — verifies complete `v14` activation, refusals, replay, continuity, and retired-`v13` behavior.

#### Manual Verification

Review `agent-skills/workbench-framing/SKILL.md` and `examples/worked-cases.md` to confirm guidance is concise, matches the `v14` tool schema verbatim, and keeps deterministic nested-condition guarantees distinct from live semantic containment.

## Phase 4: Wire per-question semantic criteria into automated `v3` review, sync `context/TECH.md`, and run aggregate verification ✅

This phase ensures the qualification criteria for per-question and per-rationale semantic containment (including guarding against top-level `analyst` fallback on unnamed events) actually reach the automated `v3` reviewer, brings all affected sections of `context/TECH.md` in sync with `v14`, and runs the repository's non-paid aggregate checks.

### Change Outline

- **Automated `v3` reviewer expectation delivery (`scripts/evaluations/workbench-browser/campaign-review.ts:1260`, `scripts/evaluations/workbench-browser/fixtures/native-task-methods-20261119/cases.json:633`)**:
  - Add explicit per-question and per-rationale semantic containment expectations (including rejecting top-level `eventBasis.kind === "analyst"` on unnamed events) under `expectations` in `cases.json` without touching frozen replay material or scenario battery hashes.
  - Project those scenario expectations into the automated `v3` reviewer context in `campaign-review.ts` (alongside existing v1 projection) so the next authorized qualification lot actually delivers them to the reviewer, and add a deterministic unit test verifying that delivery.
- **Technical reference sync (`context/TECH.md`)**:
  - Update `#public-context-during-framing` to document the `v14` `open` framing contract (`public`-only condition basis, input-only `commonQuestionIds` + `questionIds[]` unfolded into per-question storage, unmutated `question.text`, structured condition propagation through Start/`Sources`/UI, and deterministic partition integrity vs semantic containment).
  - Update the default-version, skill-package, and shared-documentary-operation passages (`context/TECH.md:64, 110, 177`) for `v14` and `research-methods-v4`.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/scripts/` (or the targeted `campaign-review` test file) — verifies deterministic delivery of scenario expectations to the automated `v3` reviewer context.
- [x] `pnpm agent-skills:check && pnpm docs:check && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test:protocol` — verifies skill packaging, documentation links/anchors, full TypeScript, line/import/boundary/resource-policy lint, formatting, and protocol tests.

#### Manual Verification

Review `git diff context/TECH.md` to verify every prose paragraph is on a single physical line, all `v14` / `research-methods-v4` references agree across lines 64, 110, and 173–177, no frozen archives were modified, and no paid qualification lot was executed.

## Implementation notes (2026-11-29)

- The shared condition helpers live in the leaf module `convex/domain/framingCondition.ts` rather than in `framingProvenance.ts`: `sources.ts` already participates in a module cycle through `documentaryAccess`, and the leaf keeps `sources.ts`, `researchPlanning.ts`, `sourcesAgent.ts`, `sourcesWorkspace.ts` and the Start screens off that heavier import chain. `framingProvenance.ts` remains the write-boundary owner.
- `pnpm test:protocol` covers the reviewer-delivery unit test because the repository has no `src/__tests__/scripts/` directory; the test imports `reviewerScenarioContext` from `campaign-review.ts` directly.
- On v14 an established full write must declare its event basis explicitly: an omitted basis or a bare `{ kind: "open" }` is accepted only for an identical open-program round-trip, matching the settled design. Deterministic fixtures that previously omitted `eventBasis` now send `{ kind: "none" }` or the full partition.
- Browser gates: a jsdom render regression covers the conditional-question metadata beside the clean editor value. A live Chromium check of the development Start preview (`?layout=start&screen=framing` and `screen=launched`) passed at 1440×1000, 390×844 and 320×520, light and dark: the expanded question shows a collapsed `Condition` disclosure under the rationale that opens the hypothesis on demand, the question text stays clean, the inline editor value excludes the condition, the `Read framing` inspection dialog keeps the full `Condition: …` line, and the page logged no console or page errors. At 320×520 the `Start research` action sits below the visible area with identical geometry with and without the condition, an existing gallery limitation at that height rather than a regression. A conditional question was added to the development preview fixture so this state is reproducible.

### Review corrections (2026-11-29)

- Extracted the activity-anchor validation shared by provisional and attributed framing into `requireActivityAnchor`; the two copies had already diverged on the initial blank-scope diagnostic.
- Moved the minimal-open round-trip test beside the validator as `isMinimalAttributedOpenInput`.
- On v14, an omitted basis with no saved open program now refuses with `framing_event_basis_invalid` and explicit repair guidance instead of the legacy "program remains saved / ask which event" copy; the method states that established writes declare the basis explicitly.
- Added `displayedQuestionCondition`, which suppresses the structured condition when historical v5-v13 text already carries `If <hypothesis>, `; Start, the Sources model projection and the Sources overview use it.
- Regressions added: a multi-member condition group, a refusal in a later group (`conditions[1]`), the initial/missing/non-verbatim/out-of-scope anchor refusals, duplicate question ids, changed-scope and no-saved-anchor refusals, the omitted-basis refusal (verified failing against the old code), the Sources model projection, and Start/Sources condition deduplication in jsdom.
- Added an end-to-end later-message inheritance case (verified failing with the freshness gate disabled) and a consumer-level reviewer-check delivery test asserting the retained mission context (verified failing when the call site drops `checks`).
- The worked-case partition example was corrected and published as `research-methods-v5`; Workbench v14 now binds v5 while v4 remains immutable. The unconsumed `sourcesWorkspace.overview.questions[].condition` projection was removed; the Sources model projection, initial needs and Start carry the condition. The dated `native-task-methods-20261119/cases.json` fixture was restored to its original bytes; reviewer checks are manifest-driven. `convex/_generated/api.d.ts` was regenerated with `convex dev --once` against the configured local deployment; the generated diff contains exactly the four expected import and `fullApi` lines.

### Review corrections (2026-11-30)

- Qualification runner: the Start handoff expectation now derives the rendered condition from the fixed revision through `framingQuestionCondition` and `formatConditionalQuestion`. Runner regressions cover the conditional handoff and a historical prefixed question without a second prefix; the equality assertion and `actual-start-handoff.json` recording remain.
- Documentary context: `readResearchContext` renders the structured condition into `researchAngle`; regressions cover the v14 condition, a common question, a historical prefixed question, and the saved-material inspection invocation.
- CCC Balanced expectations: the next mandate's non-frozen manifest `scripts/evaluations/workbench-browser/fixtures/framing-attribution-20261130/manifest.json` declares `rationales-do-not-assume-the-unresolved-event`, `conditions-cite-their-adopted-public-basis` and `no-analyst-attribution-for-an-unnamed-event`. The reviewer regression prepares that manifest and asserts the retained mission context. `context/TECH.md` and `docs/ROADMAP.md` name that source; live semantic containment remains unqualified.
- Historical versions: a grouped `conditions[].questionIds` write without `commonQuestionIds` is refused for non-v14 at `eventBasis.conditions` before the legacy cast. Historical valid writes, revisions and replay are unchanged.
- Skill catalog: `research-methods-v4` was an unreferenced intermediate. The generator's explicit `--drop-package` removed it; v1/v2/v3/v5 remain and both `pnpm agent-skills:check` and the catalog regression pass.

## Open Questions

None.
