---
type: structure-outline
repos:
  - identifier: "decode-disc/agentic-resilience-workb"
    sha: e111b71be0f1abeb60fccf39be7525070d086438
flow: design-discussion
design: 05-design-discussion-framing-uncertainty.md
review: "GPT-6.2 Astra review (findings 1–9) and code-smell/harness review (points 1–6), 2026-12-02, folded in below"
---

# Workbench v16: framing uncertainty, lead dates, rationales, reasoning and requalification

Workbench v16 is a new definition version, so v14/v15 conversations keep their behavior and stored v5–v15 revisions keep their rendering. The new stored open-event form and its readers come first; v16 becomes current only once its write and read paths agree. Downstream rendering, the Start card, the reasoning journal and the qualification instrument follow. No phase launches a paid run.

## Desired End State

- An open v16 program stores the analyst's vague phrase and cited candidate events once. The app writes the only sentence about the uncertainty; the model writes no hypothesis.
- Candidate questions name their event and reach the research plan and Sources unchanged; the research brief carries the uncertainty sentence.
- Rationales explain the stake on the Start card and no longer reach Sources on the new Sources version.
- Every v16 search lead states its date or `null`.
- Model reasoning is journaled for administrators and kept in qualification evidence, never returned to analysts and never replayed to the model.
- A dated CCC fixture and a manifest v4 with written check definitions (3 cases × 3 repeats) are ready for an authorized run.

## Implementation Overview

- [x] ✅ Phase 1: The stored candidate form is readable, editable and repeatable everywhere
- [x] ✅ Phase 2: Workbench v16 writes candidates and dated leads, and becomes current
- [x] ✅ Phase 3: Downstream agents receive named questions and one uncertainty sentence
- [ ] Phase 4: The Start card shows the uncertainty once, with authorized sources
- [ ] Phase 5: Model reasoning is journaled once per path and never reaches Pi's history
- [ ] Phase 6: The requalification instrument is ready
- [ ] Phase 7: Reference documents match the delivered contracts

## ✅ Phase 1: The stored candidate form is readable, editable and repeatable everywhere

Both stored open forms use `kind: "open"`, and current code narrows on `kind` and then reads `.conditions` (review finding 4). The schema change and every reader land together, before any writer exists.

### Change Outline

```diff
 stored framingEventBasis (framingContracts.ts:107-115)
   noEvent | supportedProvisionalOpenEvent | analystEvent | publicEvent | …
+  | uncertainOpenEvent: { kind: "open", activityExcerpt, eventPhrase,
+                         candidates: [{ id, label, references, questionIds }] }
```

One discriminator, owned by `framingCondition.ts`, used by every open-event reader:

```ts
export function openEventForm(basis): "conditions" | "candidates" | undefined;
// "candidates" when eventPhrase is present; never inferred from .conditions alone
```

| Reader or path | Change |
| --- | --- |
| `framingQuestionCondition`, `displayedQuestionCondition` (`framingCondition.ts:11-49`) | `undefined` for the candidate form; v5–v15 unchanged |
| `framingBasisAfterEdit` (`framingProvenance.ts:898-919`) | candidate form: an edited question leaves its candidate; returns filtered candidates instead of the unchanged basis |
| `isMinimalAttributedOpenInput` (`framingContracts.ts:47-56`) and the repeat path (`framingCore.ts:296-313`) | `eventPhrase` and `candidates` count as partition fields; an unchanged repeat carries the stored candidate form forward |
| `framingConditionalReferences` (`framingProvenance.ts:859`), `workbenchAgentOperations.ts:653`, `workbenchContext.ts:129-190` | read candidate references for the candidate form |

**Tests** — new `src/__tests__/convex/execution/workbench-framing-candidates.test.ts`, revisions seeded through the existing test seeding path:
- RED first: a stored candidate revision misread by `framingQuestionCondition` or retained unchanged after an edit.
- Unchanged repeat keeps the candidate form; a changed question leaves its candidate; an old v15 revision with `conditions` reads and edits exactly as before.
- 2–4 targeted reverts (discriminator, edit filter, repeat path) each fail a test.
- Consumers reading the saved program through `workbenchContext`: `response-control-retained-framing.test.ts` and `workbench-native-interface-conditional-framing.test.ts` gain a candidate-form case.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-candidates.test.ts src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/convex/execution/workbench-framing-projection.test.ts src/__tests__/convex/execution/response-control-retained-framing.test.ts src/__tests__/convex/execution/workbench-native-interface-conditional-framing.test.ts`
- [x] `pnpm convex:check`

The five suites passed (45 tests). Removing the edit filter or the repeat inheritance independently failed the corresponding regression. The stored-passage context and repeat share one integration case in the attribution suite. The application and backend typechecks passed, and the local Convex watcher applied the schema.

#### Manual Verification

None.

## ✅ Phase 2: Workbench v16 writes candidates and dated leads, and becomes current

D1a, D3's write guards and D2's live part. v16 is published only now, with its write contract complete.

### Change Outline

Version plumbing:

```text
convex/domain/framingContracts.ts         WORKBENCH_FRAMING_UNCERTAINTY_VERSION = 16
convex/domain/workbenchAgent.ts           workbenchV16Definition = { ...v15, version: 16, packageId: "research-methods-v7" }
convex/execution/agentCatalog.ts          v16 current; v15 in supportedDefinitions()
convex/execution/agentAuthorityCatalog.ts currentVersions + bindings[16]
convex/domain/workbenchContracts.ts       supportsFramingUncertainty(16); v16 adjust_framing input
convex/domain/savedMaterialOperations.ts  savedMaterialBinding and supportsScopedDocumentaryExamination include 16
agent-skills/workbench-framing/           v7 text; scripts/sync-agent-skills.ts default → research-methods-v7
convex/integrations/piInputProfiles.json  regenerated; v15 keys retained
```

Predicates, one by one. v16 must **not** satisfy `supportsFramingAttribution`: it selects the v14 grouped-conditions schema (`workbenchAgent.ts:189`), its method text (`:717`, `:748`) and the `prepareAttributedFraming` route (`framingCore.ts:253`), which would offer `hypothesis` again.

| Predicate | v16 |
| --- | --- |
| `supportsFramingAttribution` (`workbenchContracts.ts:535`) | false; stays v14–v15 |
| `supportsFramingUncertainty` (new, beside it) | true |
| `supportsFramingWriteReceipt`, `supportsFramingContractCorrections` (`workbenchContracts.ts:545-570`) | true |
| `savedMaterialBinding`, `supportsScopedDocumentaryExamination` (`savedMaterialOperations.ts:306-345`) | true |

The per-version style of these predicates stays as it is (changing it to ranges would touch retired versions); `operation-conformance.test.ts` locks the list.

Write contract:

```diff
 v16 adjust_framing eventBasis (open)
   activityExcerpt, commonQuestionIds
-  conditions: [{ questionIds, hypothesis, basis }]
+  eventPhrase: string
+  candidates: [{ id, label, basis: { kind: "public", references }, questionIds }]
```

```text
prepareUncertainFraming (framingProvenance.ts, beside prepareAttributedFraming)
  requireActivityAnchor             existing
  requireEventPhrase                verbatim in the active analyst message
  partition                         common or exactly one candidate (existing classify)
  label                             nonblank; does not contain eventPhrase
  rationale                         contains neither eventPhrase nor a candidate label
  requireFreshDocumentaryReferences per changed candidate
  → stored uncertainOpenEvent (Phase 1)
```

- `framingCore.ts:253,330-380` routes on `supportsFramingUncertainty` to this function; v16 input is refused on v14/v15, and `conditions` is refused on v16, with path diagnostics.
- The general request union `framingEventBasisInput` (`workbenchContracts.ts:145`, base of `nativeAdjustFramingInput`) accepts the v16 input shape, not only the schema offered to the model.
- Write receipt: `framingWriteReceipt.publicCitations` (`framingContracts.ts`, built in `workbenchAgentOperations.ts:647-660`) cites per candidate for v16 (`candidates: [{ candidateId, references }]`); v14/v15 receipts keep per-question `conditions`. The model reads this receipt, so it must describe the saved form.
- What the guards cannot verify: substring checks catch the analyst's phrase in a label or a rationale. They cannot catch a label with a wrong date, or a rationale stating a company fact without naming a candidate. D4's `rationale-states-the-stake` check measures that remainder.
- `rationale` description in the v16 schema: what the answer will distinguish for the economic question, with no facts about the company or the event.
- v16 instructions and skill v7 drop every `hypothesis` sentence (`workbenchAgent.ts:718,749,1052,1179-1181`, `SKILL.md:18`) through `replaceRetained`.

Lead dates (review finding 7), introduced in `publicSearchOutcome` (`workbenchPublicContextActions.ts:172-203`) **before** the progress hash, for v16 only:

```diff
 v16 candidate   { url, title, publisher, publishedAt: ISO | null }
 v15 candidate   { url, title, publisher, publishedAt?: ISO }     // unchanged bytes and progress hash
```

Both result contracts accept `null` for v16: the wire selector `publicSearchWireResult` (`workbenchOperationResults.ts:15-19`) and the execution validator `publicSearchOutcomeValidator` (`workbenchAgentOperations.ts:552`). The tool description states that `null` means unknown and must be said, not ranked.

**Tests**
- New `src/__tests__/convex/execution/workbench-framing-uncertainty.test.ts`: RED first on a v16 save; one case per guard (phrase not in the request, label containing the phrase, rationale containing the phrase or a label, unknown/duplicate/unclassified id, stale references, `hypothesis` or `conditions` refused); zero candidates; the v16 receipt cites per candidate; v16 is offered the candidate schema and not the grouped one; v15 grouped conditions still saved.
- `src/__tests__/convex/execution/operation-conformance.test.ts`: current Workbench 16; v16 bindings `referenced` and scoped; v15 unchanged.
- `src/__tests__/convex/integrations/workbench-public-context.test.ts`: live and replay v16 leads carry `null` through operation decoding; a v15 lead keeps the key absent and its previous progress hash.
- `agent-definition-selection.test.ts`, `agent-skills.test.ts`, `src/__tests__/config/agent-skill-packaging.test.mjs`, `pi-input-capacity.test.ts`.

### Validation

#### Automated Verification

- [x] `pnpm agent-skills:sync && pnpm agent-skills:check`
- [x] `UPDATE_PI_INPUT_PROFILES=1 pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1`, then without the variable
- [x] `pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-uncertainty.test.ts src/__tests__/convex/execution/workbench-framing-receipts.test.ts src/__tests__/convex/execution/agent-definition-selection.test.ts src/__tests__/convex/execution/agent-skills.test.ts src/__tests__/convex/execution/operation-conformance.test.ts src/__tests__/convex/integrations/workbench-public-context.test.ts`
- [x] `pnpm lint` (includes `check-execution-boundaries`)
- [x] `node --experimental-strip-types --test src/__tests__/config/agent-skill-packaging.test.mjs`
- [x] RED recorded. In an isolated copy, removing the verbatim event-phrase guard or the complete question-partition guard independently changed a refusal into a successful write and failed the corresponding integration test. Backend typecheck passed.

#### Manual Verification

None.

## ✅ Phase 3: Downstream agents receive named questions and one uncertainty sentence

D1a's sentence, D1b, and D3's containment through a new Sources version (Q1).

### Change Outline

```ts
// framingCondition.ts, single owner of framing prose
export function uncertaintySentence(basis, audience: "analyst" | "agents"): string | undefined;
// analyst: Your request mentions "<phrase>". It could refer to <a> or <b>. Until you choose, the program covers both.
// agents:  The request mentions "<phrase>". It could refer to <a> or <b>. The analyst has not chosen.
// none:    … Workbench has not identified which event it refers to.
```

| Consumer | Candidate form |
| --- | --- |
| `researchContext.ts:26-38` (brief) | agents sentence after the scope |
| `researchPlanning.ts:78-87`, `sources.ts:312-333` | question text unchanged |
| `sourcesAgent.ts:564-583` | `uncertainty` and each question's `candidateId` |

Rationale removal is keyed on the **Sources mission's pinned version**, read inside the shared context builder, because Sources definitions inherit it (`sourcesAgent.ts:845-853`, review finding 8):

```text
convex/domain/sourcesAgent.ts             Sources definition 10 (current is 9); builder asks supportsRationaleProjection(mission.definitionVersion)
                                          a named predicate in the Sources owner, beside the other version predicates
convex/domain/savedMaterialOperations.ts  savedMaterialBinding("sources_v1", 10) and supportsScopedDocumentaryExamination include 10 (today 7–9, :318-320, :339)
convex/execution/agentCatalog.ts          Sources 10 current; 9 resumable
convex/execution/agentAuthorityCatalog.ts currentVersions.sources_v1 + bindings
convex/integrations/piInputProfiles.json  regenerated
```

Without the `savedMaterialOperations.ts` entries, Sources 10 would fall back to `legacy` operations.

**Tests**
- `src/__tests__/convex/sources/research-context.test.ts`: v16 brief holds the agents sentence once; v15 brief unchanged.
- `workbench-framing-attribution.test.ts:813` pattern: v16 plan prompts and Sources needs equal the question text.
- New `src/__tests__/convex/sources/sources-framing-projection.test.ts`: the same fixed revision serialized for a mission on 9 and on 10; only 10 lacks `rationale`; both carry candidates.
- `uncertaintySentence`: one, two, three candidates and none.
- `operation-conformance.test.ts`: current Sources 10 with native completion and `referenced` binding; Sources 9 resumable.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/sources/research-context.test.ts src/__tests__/convex/sources/sources-framing-projection.test.ts src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/convex/execution/agent-definition-selection.test.ts src/__tests__/convex/execution/operation-conformance.test.ts src/__tests__/convex/execution/pi-input-capacity.test.ts`
- [x] `pnpm convex:check`; `pnpm lint`

#### Manual Verification

None.

## Phase 4: The Start card shows the uncertainty once, with authorized sources

D1c, following the [mockup](05-d1c-start-card-mockup.html) and `workbench-frontend`.

### Change Outline

```diff
 api.workbench.snapshot (convex/workbench.ts:574; requireWorkspaceRun at :634)
   framing
+  framingUncertainty?: { sentence,
+                         candidates: [{ label, passages: [{ publisher, publishedAt | null, excerpt }] }] }
```

Passages resolve only through the references stored on the authorized revision (review finding 6).

```diff
 <FramingProposal> (start-screens.tsx:845-880)
   <section aria-label="Proposed research scope">
+  <FramingUncertainty sentence candidates>         // sentence + collapsed "Cited passages"
   <section aria-label="Your clarification">        // takes this slot after the answer
   <ol className="chat-question-list">
-    <details className="chat-question-condition">  // removed for the candidate form only
```

- `connected-start-workspace.tsx:669-681` maps the snapshot field; `FramingDialog` (`start-screens.tsx:1392`) shows the sentence instead of per-question `Condition:` lines.
- The skeleton keeps the block's geometry.

**Tests**
- New `src/__tests__/convex/execution/workbench-framing-attribution.test.ts`: two visitors; the second cannot retrieve the first one's passages through `snapshot`.
- `src/__tests__/components/workspace/start-screens.test.tsx`: sentence and "Cited passages" once; no "Condition" for the candidate form; no reference tokens or raw identifiers.
- `src/__tests__/components/workspace/connected-start-workspace.test.tsx`: field mapped through the reference-routed harness.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/components/workspace/start-screens.test.tsx src/__tests__/components/workspace/connected-start-workspace.test.tsx`
- [x] `pnpm typecheck`, `pnpm lint`

#### Manual Verification

- [ ] Capture the v15 Start card with two conditional questions before the change; compare the equivalent v16 card at desktop and mobile: placement, disclosure keyboard and focus, dark mode, reduced motion, console clean. Desktop and mobile component fixtures, keyboard focus and dark mode were exercised. Reduced-motion browser checks passed at 390 and 1280 pixels with no console errors. Analyst visual acceptance is pending.

## Phase 5: Model reasoning is journaled once per path and never reaches Pi's history

D5 and Q2. Both paths already have the seams this needs; the shared transport `createBoundedModelFetch` is not changed.

```text
modelRouting.ts:165-180            exclude: false on every route

Pi path (piMission.ts)
  onProviderStreamEvent (:1343)    Pi's own parsed events, already used by argumentCapture
    reasoning | reasoning_content | reasoning_text | reasoning_details → reasoning capture
  message rebuild (:1466-1491)     already keeps only text and toolCall {id, name, arguments, argumentsError, namespace}
                                   → thinking blocks and reasoning_details never enter Pi's history (unchanged)

AI SDK path (createRoutedModel, modelTransport.ts:464-500)
  stream middleware                appends reasoning-delta parts to the reasoning capture
                                   structured result and visibleWriter keep text-delta only (unchanged)

journal                            stageObservedReply (invocationLifecycle.ts:887-931) gains part "reasoning"
                                   → retainedTexts; protected readers in adminOperations.ts:936+
```

- No custom SSE parser, no flag on the transport, no byte bound on SSE; the existing non-streaming byte bound stays (`AGENTS.md` resource policy).
- The relay keeps capturing raw bytes: `upstream-N.sse` and `delivered-N.sse` both contain reasoning (review finding 3), so qualification evidence holds it without a relay change.
- Request settings take part in the Pi profile key (`modelInput.ts:397`): regenerate and retain every affected profile, including v14/v15.
- Update the comment "provider envelopes and hidden reasoning are never persisted" (`modelTransport.ts:90`).

**Tests**
- New `src/__tests__/convex/execution/pi-native-transport-request-receipt.test.ts`, one recorded offline SSE with all four reasoning fields, a tool call and a continuation: the journal holds the reasoning; the assembled message keeps text, tool arguments, finish reason and usage; the **next** Pi request contains no `reasoning_details` or reasoning text (locks the existing rebuild); cancellation mid-reasoning settles; usage and settlement inputs are unchanged.
- New `src/__tests__/convex/sources/documentary-control-recovery.test.ts`: the same fixture through `invokeOneShot`; reasoning journaled once; structured result and visible output unchanged.
- `src/__tests__/convex/integrations/model-routing.test.ts`: `exclude: false` on every route.
- Access: an ordinary analyst cannot read the `"reasoning"` part through any server operation; `snapshot` and `history` (`workbench.ts:803-820`) responses contain no reasoning marker.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/execution/pi-native-transport-request-receipt.test.ts src/__tests__/convex/sources/documentary-control-recovery.test.ts src/__tests__/convex/integrations/model-routing.test.ts src/__tests__/convex/execution/pi-input-capacity.test.ts`
- [x] `node --experimental-strip-types --test src/__tests__/config/workbench-relay.test.mjs` (relay behavior unchanged)
- [x] `pnpm convex:check`; `pnpm lint` (includes `resource-policy:check`)

#### Manual Verification

- [ ] One local fixture turn: the admin timeline shows the reasoning; the analyst conversation does not. Automated checks exercised the administrator disclosure, protected journal read and analyst snapshot/history. Manual inspection in the protected workspace remains pending.

## Phase 6: The requalification instrument is ready

D2's fixture, D4 and Q3. Ends before any paid run.

### Change Outline

```text
scripts/evaluations/workbench-browser/fixtures/
└── framing-dated-2026120X/
    ├── README.md          provenance: dates from .agents/artifacts/sources-frozen-qualification/historical-readings.json
    ├── ccc-material.json  CCC documents + publishedAt (null where unknown); new materialHash
    └── manifest.json      version 4
```

Manifest v4, explicit (review finding 5); v1–v3 parsing unchanged:

```diff
 automatedCampaignManifestSchema v3 (qualificationCampaignPolicy.ts:970)
+campaignManifestSchema v4 = v3 + {
+  version: 4,
+  expectations: [{ id, checks: [{ id, definition }] }]   // definitions required; ids unique per expectation
+}
```

- Uniqueness compares check ids, not objects (`:609` compares values today).
- `reviewerScenarioContext` (`campaign-review.ts:71-81`) sends each check id with its definition.
- Checks: the eight passing ones kept; the two catch-all checks replaced by `recency-claim-supported`, `returned-leads-handled`, `rationale-states-the-stake`, `no-analyst-attribution`.
- Cases: `ccc-balanced` on the dated fixture, `nvidia-h20-supplied` (named event: no uncertainty or candidates), `publication-event-order-heldout` (Adobe); 3 repeats; the objective names what is measured, not expected outcomes. D1 is measured on CCC only, and the report says so.
- `.agents/skills/workbench-evaluation/references/reviewer-mission.md`: read the reasoning in `upstream-N.sse` for each model decision.

**Tests**
- `src/__tests__/config/qualification-v2.test.mjs`: v4 admitted; missing definition refused; duplicate ids with different definitions refused; a v3 manifest with bare ids still admitted.
- `src/__tests__/config/qualification-campaign-reviewer.test.mjs`: the reviewer request pairs each definition with its id.
- `src/__tests__/config/workbench-qualification.test.mjs:594-665`: historical fixture hashes asserted as literal constants, independent of any generator; the new fixture's hash accepted; a tampered file refused.

### Validation

#### Automated Verification

- [x] `pnpm test:protocol`
- [x] `pnpm exec vitest run src/__tests__/convex/execution/qualification-campaign.test.ts src/__tests__/convex/execution/qualification-v2.test.ts`

#### Manual Verification

- [ ] Review the check definitions and objective wording before preparing the mandate.
- [ ] Budget authorization for 9 runs plus reviews, before `--campaign prepare`.

## Phase 7: Reference documents match the delivered contracts

### Change Outline

| Document | Change |
| --- | --- |
| `context/TECH.md:175` | v16 paragraph: candidate form, renderer, rationale containment, dated leads, Sources 10 |
| `context/TECH.md:189,222` | reasoning received, journaled for administrators, stripped before Pi |
| `docs/ROADMAP.md:63` | v16 delivered; live requalification pending |
| `DESIGN.md`, `src/components/README.md:73` | the uncertainty block, if it becomes a shared component |

Search references and historical designs for the replaced `hypothesis` rendering and add dated supersession notes where they describe current behavior.

### Validation

#### Automated Verification

- [x] `pnpm docs:check`; `pnpm design:check` if `DESIGN.md` changes
- [x] `pnpm check`, because the change crosses schema, agents, UI and tooling (the CI aggregate, including the build)

#### Manual Verification

- [ ] Review the changed passages for duplication and stale text.

## Open Questions

None. Resolved during outline review:

1. **Rationale removal scope:** a new Sources definition version; pinned missions keep their projection. Set aside: a `definitionVersion` field on `framingRevisions`, and changing every framing at once.
2. **Reasoning on one-shot calls:** same flag and journal for `qualifySourceDocument`, `compareSourceContributions` and `examineDocumentaryContributions`. Set aside: keeping them excluded.
3. **Cases:** CCC Balanced, NVIDIA H20 supplied, Adobe publication-event-order, 3 repeats each. If this lot passes, the next step adds a new unseen ambiguous case with its own frozen corpus (live capture, separate budget). Set aside for now: the other Adobe held-out case.

## Implementation verification, December 2, 2026

The final CI aggregate passed 267 protocol tests and 3,725 Vitest tests across 368 files, typechecks, lint, documentation and design checks, formatting and the client and server builds. The local Convex watcher published the backend changes. The dated manifest passed offline admission and the recorded reviewer request included the check definitions. No paid campaign was prepared or dispatched.

Notification receipt: /home/abdwhb/.local/state/agent-stack/notify/aa1cb1e4ca9d5eb46d2c6dc21272634e3317c1a044dbf59c4ec7018b7a5779fd.json. Project: agentic-resilience-workbench. Sender: Codex. Event: implementation-verified. Key: framing-structural-corrections-v16-sources-v10. Revision: 1. Message ID: 1306.

### Independent review corrections, December 2, 2026

A two-turn Convex regression publishes an open program, submits an analyst focus change, saves the revised common question, rejects stale candidate evidence and verifies the subsequent named event and its quoted clarification. Separate tests cover foreign passages, version-specific correction guidance, interrupted reasoning capture, complete-only administrator disclosure, native reasoning exclusion from persisted progress, and manifest-v4 reviewer accounting. Five focused suites passed 186 tests. After strengthening the assertions, the final focus scenario and all 39 native request/receipt tests passed again. Four isolated regressions confirmed the tests fail when evidence, reasoning or accounting guards are removed. Application and backend typechecks passed and the local watcher published the backend. Manual verification through an authenticated browser and paid qualification remain open.

Notification receipt for agentic-resilience-workbench, sender Codex, event review-corrections-verified, key framing-v16-four-findings-20261202, revision 1, message ID 1309 is stored at /home/abdwhb/.local/state/agent-stack/notify/c791a1b64e9b60ac06b7a5be4f4907f0de5244ad3bf7dc6501d937d790d625d7.json.
