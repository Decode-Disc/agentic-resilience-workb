---
type: structure-outline
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b197014f2d570c6636c597baf1f8a93bdfb98ad0"
flow: tdd
---

# Implementation Outline: Framing v19 Qualification Corrections

Execute the settled [TDD](04-tdd-qualification-corrections.md) across five dependency-ordered phases: shared multi-issue refusal transport (Phase 1), `research-methods-v11` + Workbench v20 Zod 4 contract and single-pass diagnostics (Phase 2), deterministic chronology advisories and one-shot publication gate (Phase 3), one-click atomic event choice + `Suggest questions` (Phase 4), and automated Pi reviewer resilience + pin-compatible navigation (Phase 5). Each phase follows test-first `RED -> GREEN` at its owning boundary and keeps historical v1–v19 definitions, profiles, and `"open"` revisions intact.

## Desired End State

Workbench v20 validates `adjust_framing` from one Tier-1-safe Zod 4 source, stores and projects `kind: "unresolved_event"` and per-question `candidateIds` end-to-end, returns all independent validation issues in one refusal pass, and gates un-reconciled chronology once at publication while tools remain open. Analysts resolve candidate events in one atomic click that immediately filters the program and queues or steers Workbench to fill freed question slots, with a quiet `Suggest questions` footer action beside `Add question`. The automated Pi campaign reviewer classifies HTTP and OpenAI Responses API errors upfront, preserves fail-closed `failed_reserved` accounting, retries bounded transient stream failures without losing session state, replays journals safely, and navigates lots through pin-compatible `scenarioDigests`.

## Implementation Overview

- [x] Phase 1: Unify shared operation refusal transport on `issues[]`
- [x] Phase 2: Publish `research-methods-v11` and register Workbench v20 (`unresolved_event`, Zod 4 schema, `candidateIds`, single-pass diagnostics)
- [x] Phase 3: Enforce deterministic chronology advisories, one-shot completion gate, and compact response-control facts
- [x] Phase 4: Wire one-click atomic `framing.chooseEvent`, `Suggest questions`, and multi-candidate UI consumers
- [x] Phase 5: Harden automated Pi reviewer retries, journal replay, and pin-compatible `scenarioDigests`

## Phase 1: Unify shared operation refusal transport on `issues[]` ✅

Replace singular `validation` truncation with one bounded `issues[]` refusal contract across the shared execution harness so every agent (Workbench and Sources) preserves all independent field errors. This comes first because Phase 2's single-pass framing diagnostics and Phase 3's completion feedback depend on multi-issue transport.

### Change Outline

```text
convex/
├── resourcePolicy.ts                         # + MAX_VALIDATION_FEEDBACK_ISSUES canonical cap
├── execution/
│   ├── errors.ts                             # executionFailureValidation -> executionFailureIssues + buildOperationRefusal
│   ├── executionProtocol.ts                  # preparedSubmission / requestInput / operationRefusal write issues[] (legacy validation? read-only)
│   ├── operationContracts.ts                 # multi-issue resolveFeedbackFailure bounded by MAX_VALIDATION_FEEDBACK_ISSUES
│   ├── journal.ts                            # refusalIssues(outcome) helper; project { issues } into operationContextObservation
│   ├── agentDefinition.ts                    # render one "Repair <path>: <expected>" line per issue via refusalIssues()
│   ├── operations.ts                         # persistOperationRequest + scheduled documentary refusal (:1214) use buildOperationRefusal
│   └── invocationResponseAdoption.ts         # adopt multi-issue refusal via shared builder
├── integrations/
│   └── piInvocation.ts                       # write issues[] instead of singular validation (:120, :206)
├── sources/
│   └── examineContributions.ts               # migrate direct singular validation return (:202) to issues[]
├── domain/
│   ├── sourcesAgent.ts                       # replace direct ConvexError.data.issues inspection (:807) with shared builder
│   └── workbenchAgentOperations.ts           # migrate executionFailureValidation (:65) to executionFailureIssues / buildOperationRefusal
├── sourcesMissionActions.ts                  # migrate :114 direct return and :132 catch to shared builder
└── workbenchPublicContextActions.ts          # migrate :547 catch to shared builder
```

Keep one canonical write field (`issues`) and one read-only historical fallback (`refusalIssues`) for pre-existing database rows:

```diff
# convex/execution/executionProtocol.ts (preparedSubmissionValidator, requestInputValidator, operationRefusalValidator)
  v.object({
      kind: v.literal("refused"),
      code: v.string(),
+     issues: v.optional(v.array(validationFeedbackValidator)),
      validation: v.optional(validationFeedbackValidator), // read-only legacy compatibility; never written
  })
```

```ts
// convex/execution/errors.ts
export function executionFailureIssues(error: unknown): ValidationFeedback[] | undefined
export function buildOperationRefusal(
    kind: "refused" | "unavailable",
    code: string,
    issues?: readonly ValidationFeedback[],
): { kind: "refused" | "unavailable"; code: string; issues?: ValidationFeedback[] }

// convex/execution/journal.ts (shared read helper)
export function refusalIssues(outcome: {
    issues?: readonly ValidationFeedback[];
    validation?: ValidationFeedback;
}): readonly ValidationFeedback[]
```

- **Schema error collection:** Update `resolveFeedbackFailure` (`convex/execution/operationContracts.ts`) to collect independent object-field and array-item schema failures up to `MAX_VALIDATION_FEEDBACK_ISSUES` in one pass rather than stopping at the first invalid property.
- **Refusal test updates:** Migrate the 14 existing test suites asserting singular `validation:` (listed in Automated Verification below) to `issues[]`, and add `RED -> GREEN` cases for multi-issue preservation, cap truncation at `MAX_VALIDATION_FEEDBACK_ISSUES`, legacy `validation` read fallback in `journal.ts` / `agentDefinition.ts`, and `examineContributions` `invalid_output` preserving its `documentaryControl` issue through `sourcesMissionActions`.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/operation-conformance.test.ts src/__tests__/convex/execution/operation-result-contracts.test.ts src/__tests__/convex/execution/workbench-native-interface.test.ts src/__tests__/convex/execution/workbench-native-interface-conditional-framing.test.ts src/__tests__/convex/execution/pi-native-transport-completion.test.ts src/__tests__/convex/execution/workbench-operation-effects.test.ts src/__tests__/convex/execution/workbench-prepared-material.test.ts src/__tests__/convex/execution/workbench-documentary-continuity.test.ts src/__tests__/convex/integrations/workbench-public-context.test.ts src/__tests__/convex/sources/sources-mission.test.ts src/__tests__/convex/sources/sources-diagnostics.test.ts src/__tests__/convex/sources/sources-observed-evidence.test.ts src/__tests__/convex/sources/documentary-control-recovery.test.ts src/__tests__/convex/sources/documentary-control-scheduling.test.ts` — verifies multi-issue refusal preservation, cap enforcement, legacy fallback, and zero singular writes.
- [x] `pnpm convex:check` — verifies Convex backend types across all migrated refusal producers and consumers.
- [x] `pnpm lint` — verifies Biome, imports, file line ceiling, execution boundaries, and resource policy checks.

#### Manual Verification

None.

## Phase 2: ✅ Publish `research-methods-v11` and register Workbench v20 (`unresolved_event`, Zod 4 schema, `candidateIds`, single-pass diagnostics)

Publish the updated framing method package first, then introduce Workbench v20 with a Tier-1-safe Zod 4 schema source, end-to-end `kind: "unresolved_event"`, per-question `candidateIds`, centralized compatibility helpers, and single-pass diagnostics while leaving v1–v19 byte-stable.

### Change Outline

Sequence inside Phase 2 (strictly ordered so `agentSkillPackages.json` contains `research-methods-v11` before v20 registration and profile calibration):

```text
1. Skill & method texts + scripts/sync-agent-skills.ts default package ID (v10 -> v11) -> pnpm agent-skills:sync (publishes immutable research-methods-v11)
2. Tier-1 pure Convex validators + non-Tier-1 Zod 4 schema + inputZodSchema projection pass-through (agentDefinition.ts -> modelInput.ts)
3. Centralized framingCondition.ts + single-pass framingProvenance.ts / framingCore.ts diagnostics
4. Downstream projections (workbenchContext, workbenchAgentOperations, framing, workbench, researchContext, sourcesAgent)
5. workbenchV20Definition + agentCatalog + agentAuthorityCatalog -> calibrate piInputProfiles.json & piInputProfileCatalog.json
```

```text
agent-skills/workbench-framing/
├── SKILL.md                                  # clarify public vs analyst vs unresolved_event; rebuild up to questionCapacity after identification; pre-choice Suggest questions -> common questions
├── references/event-chronology.md            # forbid transient execution state in content.scope; reconcile post-save reads
└── examples/worked-cases.md                  # align worked cases with v20 unresolved_event, candidateIds, and non-workflow financial context

scripts/
└── sync-agent-skills.ts                      # bump default --package-id (:28) from "research-methods-v10" to "research-methods-v11"

convex/
├── integrations/
│   ├── agentSkillPackages.json               # generated by pnpm agent-skills:sync (+ research-methods-v11; v1–v10 immutable)
│   ├── modelInput.ts                         # agentOperationInputSchema (:304) uses operation.inputZodSchema when present (WeakMap-cached) instead of convexToZod; preserve authored .describe() on zid() fields inside z.toJSONSchema override
│   ├── piInputProfiles.json                  # calibrated v20 entries only (v4–v19 unchanged)
│   └── piInputProfileCatalog.json            # calibrated v20 entries only (v4–v19 unchanged)
├── domain/
│   ├── framingContracts.ts                   # freeze legacyFramingQuestionValidator / legacyFramingContentValidator (v4–v19); add v20 framingQuestionValidator (candidateIds?) + unresolved_event union (pure Convex v.*)
│   ├── framingModelSchema.ts (new)           # non-Tier-1 Zod 4 v20 adjust_framing schema (.describe() + zid() + z.strictObject()) + 4 projected Zod schemas
│   ├── framingCondition.ts                   # supportsFramingUncertainty (16..20) vs supportsUnresolvedEventContract (20+); isUnresolvedEvent(); questionCandidateIds(); dropPredicateForChoice(); "Only for A or B" formatter
│   ├── framingProvenance.ts                  # single-pass defect collector; replace all bare framing_event_basis_invalid; "without surrounding quotation marks"; savedFramingReceipt uses basis.kind
│   ├── framingCore.ts                        # single-pass prepareWorkbenchFraming collecting eventBasis + provenance + capacity defects together; v20 unresolved_event dispatch
│   ├── workbenchContracts.ts                 # add canonical v20 adjust_framing branch to operationInputValidator (v4–v19 untouched)
│   ├── workbenchContext.ts                   # project kind: "unresolved_event" and question.candidateIds for v20
│   ├── workbenchAgentOperations.ts           # framingTurnReceipt supports unresolved_event alongside historical open
│   ├── workbenchAgent.ts                     # nativeWorkbenchOperation passes inputZodSchema for all 4 v20 projections (v4–v19 omit it); v20UncertaintyMethod (v16–v19 uncertaintyMethod frozen); update :758 to issues; register workbenchV20Definition
│   ├── savedMaterialOperations.ts            # include v20 in supportsFramingUncertainty documentary capability predicate
│   ├── researchContext.ts                    # consume framingCondition.ts helpers
│   └── sourcesAgent.ts                       # unify candidate projection across v20 candidateIds and historical open
├── execution/
│   ├── executionProtocol.ts                  # add optional inputZodSchema?: z.ZodType on AgentGenerationInput["operations"][string] (uses existing type-only zod import; Tier-1 clean)
│   ├── agentDefinition.ts                    # add optional inputZodSchema?: z.ZodType on AgentToolProjection; forward it through agentToolSchemas (:288)
│   ├── agentCatalog.ts                       # register workbenchV20Definition active; retain v1–v19 intact
│   └── agentAuthorityCatalog.ts              # currentVersions.workbench_v1 -> 20; retain v1–v19 authority
├── framing.ts, workbench.ts                  # consume framingCondition.ts compatibility helpers
```

Tier-1 boundary separation and live tool projection path for the four v20 Pi schemas:

```ts
// convex/domain/framingModelSchema.ts (NEVER imported by Tier 1 piControl.ts)
export const v20InitialAdjustFramingZod = z.strictObject({ ... })     // requires explicit eventBasis + activityExcerpt for unresolved_event
export const v20EstablishedAdjustFramingZod = z.strictObject({ ... }) // permits { kind: "unresolved_event" } carry-forward
export const v20InitialSingleAdjustFramingZod = v20InitialAdjustFramingZod.omit({ expectedRevision: true, messageId: true })
export const v20InitialMultiAdjustFramingZod = v20InitialAdjustFramingZod.omit({ expectedRevision: true })
export const v20EstablishedSingleAdjustFramingZod = v20EstablishedAdjustFramingZod.omit({ expectedRevision: true, messageId: true })
export const v20EstablishedMultiAdjustFramingZod = v20EstablishedAdjustFramingZod.omit({ expectedRevision: true })

// Live projection path outside Tier 1:
// nativeWorkbenchOperation (v20) -> returns { description, inputValidator, inputZodSchema }
//   -> agentToolSchemas (agentDefinition.ts:288) forwards inputZodSchema unchanged
//   -> agentOperationInputSchema (modelInput.ts:304) caches & serializes inputZodSchema directly via modelInputSchema(...)
//      (v4–v19 omit inputZodSchema and continue using convexToZod(operation.inputValidator) byte-identically)
```

- **Tests (`RED -> GREEN`):**
  - Unit parity test proving `zodToConvex(v20AdjustFramingZod)` matches the Tier-1 pure Convex validator in `framingContracts.ts` / `workbenchContracts.ts`.
  - Live projection & serializer checks exercising all four `initial`/`established` × `single`/`multi`-message combinations through `agentToolSchemas(workbenchV20Definition, snapshot)` → `agentOperationInputSchema(tool)`, asserting both ordinary field descriptions (e.g., `scope`, `eventBasis`, `candidateIds`) and the multi-message `messageId` (`zid()`) description survive into Pi's draft-7 JSON Schema, rejecting bare `{ kind: "unresolved_event" }` on `initial`, and accepting carry-forward on `established`.
  - Integration checks for v20 `unresolved_event` + multi-candidate `candidateIds` (`["c1", "c2"]`) adoption, write receipts, Sources handoff, and single-pass diagnostics (all six bare `framing_event_basis_invalid` paths, offending values, valid IDs, colliding rationale substrings, `"without surrounding quotation marks"`).
  - Historical pin test confirming a v19 mission replay stays pinned to its retained `piInputProfiles.json` key.

### Validation

#### Automated Verification

- [x] `pnpm agent-skills:sync && pnpm agent-skills:check` — publishes `research-methods-v11` cleanly and confirms v1–v10 immutability plus valid links and frontmatter.
- [x] `node --experimental-strip-types --test src/__tests__/config/agent-skill-packaging.test.mjs` — verifies skill packaging CLI checks.
- [x] `UPDATE_PI_INPUT_PROFILES=1 TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1` followed by `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1` — calibrates v20 profile entries once and verifies exact byte parity (confirming v4–v19 keys are untouched in `git diff`).
- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/integrations/model-input-nested-ids.test.ts src/__tests__/convex/execution/agent-skills.test.ts src/__tests__/convex/execution/agent-definition-selection.test.ts src/__tests__/convex/execution/workbench-framing-candidates.test.ts src/__tests__/convex/execution/workbench-framing-receipts.test.ts src/__tests__/convex/execution/workbench-framing-projection.test.ts src/__tests__/convex/execution/workbench-framing-uncertainty.test.ts src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/convex/sources/sources-framing-projection.test.ts` — verifies Zod 4 schema parity, v20 `unresolved_event` / `candidateIds`, single-pass diagnostics, Sources projection, and v19 replay stability.
- [x] `pnpm convex:check && pnpm lint` — confirms `scripts/check-execution-boundaries.ts` Tier 1 boundary passes with zero `zod` / `convex-helpers/server/zod4` leakage into `piControl.ts`.

#### Manual Verification

- [x] Inspect `git diff convex/integrations/piInputProfiles.json convex/integrations/piInputProfileCatalog.json convex/integrations/agentSkillPackages.json` to confirm only new v20 / `research-methods-v11` entries were added and zero historical v4–v19 or `research-methods-v1..v10` entries changed.

Comparison against commit `1b679c44` found 162 added native input profiles, all 2,186 existing input profiles and all 1,937 retained profiles unchanged, and an identical catalogue file. All nine previously packaged method versions match the committed manifest. Version 4 was already absent. The only added package is `research-methods-v11`. Independent code review approved the three registry files. Offline calibration attributed the exact 162 new keys and their byte counts to Workbench v20.

<!-- Outcome receipt: project agentic-resilience-workbench, sender Codex, event manual-review, key framing-v20-phase2-retained-profiles-methods-v11, base 1b679c44, message 1377, receipt ~/.local/state/agent-stack/notify/b408800fcfc04ae43bf8ab8e8746906404aad844ef93f0fe8b21a759ed7f1a76.json -->

## Phase 3: ✅ Enforce deterministic chronology advisories, one-shot completion gate, and compact response-control facts

Add non-blocking chronology advisories on v20+ `unresolved_event` and `public` saves, enforce one bounded post-save chronology review at publication while tools stay open, and emit compact chronology facts for response control within 32 KiB. This depends on Phase 1's `issues[]` feedback and Phase 2's v20 `unresolved_event` contract.

### Change Outline

```text
preparePiReply -> workbenchReplyPreparation -> readWorkbenchReplyState (tools stay open)
  ├─ version >= 20 && editable framing && in-turn adjust_framing (unresolved_event | public)
  │    ├─ build chronology projection over adopted read_public_context + acquire_document + read_in_context
  │    │    ordered by monotone readOperationCause(...).sequence
  │    ├─ compute fingerprint = hash({ revisionId, postSaveReadRequestIds, competingFacts })
  │    ├─ query agentInvocations (by_mission_and_correction) for prior correction.fingerprint === fingerprint
  │    └─ if stale/unreconciled AND fingerprint unseen:
  │         return { kind: "correct", feedback: { code: "framing_chronology_review_required", issues, fingerprint } }
  └─ clean OR fingerprint already refused:
       -> readResponseFacts (compact, deduplicated chronology summary < 32 KiB)
       -> completeResponseControl (DEFAULT_RESPONSE_CONTROL_POLICY.enabled stays false)
```

```text
convex/
├── domain/
│   ├── framingAdvisories.ts                  # competingLeadFacts covers unresolved_event + public; non-vacuous when candidates: []
│   ├── framingCore.ts                        # persistWorkbenchFraming (:592): dispatch competingLeadAdvisory on v20+ unresolved_event AND public (via supportsUnresolvedEventContract), preserving v17–v19 "open"-only gate
│   └── workbenchAgent.ts                     # readWorkbenchReplyState one-shot framing_chronology_review_required gate
├── framingAdvisories.ts                      # keep v17–v19 "open" unchanged; run competingLeadAdvisory on v20+ unresolved_event & public saves
├── execution/
│   ├── operationContracts.ts                 # add fingerprint?: v.string() on completionFeedbackValidator
│   ├── tableValidators.ts                    # add fingerprint?: v.string() on agentInvocations.correction
│   ├── invocationResponseAdoption.ts         # project only { code, issues } into invocation_refused history event (:268)
│   └── journal.ts                            # keep invocation_refused observation free of fingerprint (:411)
├── integrations/
│   └── piMission.ts                          # strip fingerprint before serializing adopted.correction (:1804) & renderCompletionToolRefusal
└── responseControlCore.ts                    # readResponseFacts emits compact deduplicated chronology summaries within RESPONSE_CONTROL_MAX_INPUT_BYTES
```

- **Fingerprint privacy boundary:** `fingerprint` exists exclusively on `agentInvocations.correction` for the indexed `by_mission_and_correction` one-shot lookup; neither the immediate model correction prompt (`piMission.ts:1804` and `renderCompletionToolRefusal`) nor the `invocation_refused` history event observation (`invocationResponseAdoption.ts:268` / `journal.ts:411`) exposes `fingerprint`.
- **Tests (`RED -> GREEN`):** Add cases in `framing-advisories.test.ts`, `workbench-framing-completion.test.ts`, `workbench-framing-attribution.test.ts`, `workbench-framing-uncertainty.test.ts`, and `pi-response-control.test.ts` covering:
  - `competingLeadFacts` and committed `adjust_framing` operation result advisories (`persistWorkbenchFraming`) on v20 `unresolved_event` and v20 `public` saves, retaining a historical v19 `"open"` case (and verifying `candidates: []` does not vacuously flag already-read background context);
  - post-save `read_public_context`, `acquire_document`, and `read_in_context` ordered strictly by `readOperationCause(...).sequence` (not `completedAt`);
  - one-shot `framing_chronology_review_required` refusal with tools open, second submission on identical fingerprint passing, new read or `adjust_framing` changing the fingerprint and re-triggering once if still unreconciled;
  - fingerprint absent from both the serialized model prompt and the `invocation_refused` history event observation;
  - v19, read-only (`preservesFraming` / `confirmationOnly`), and post-Start (`fixedFramingRevisionId`) turns never triggering the gate;
  - `readResponseFacts` on a multi-read framing turn staying well within `RESPONSE_CONTROL_MAX_INPUT_BYTES` (32 KiB).

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/domain/framing-advisories.test.ts src/__tests__/convex/execution/workbench-framing-completion.test.ts src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/convex/execution/workbench-framing-uncertainty.test.ts src/__tests__/convex/execution/pi-response-control.test.ts` — verifies advisories, sequence-ordered chronology gate, fingerprint stripping, non-triggering scopes, and compact `readResponseFacts`.
- [x] `pnpm convex:check && pnpm lint` — verifies schema/validator consistency and clean lint.

#### Manual Verification

None.

## Phase 4: ✅ Wire one-click atomic `framing.chooseEvent`, `Suggest questions`, and multi-candidate UI consumers

Turn candidate selection into a single atomic Convex transaction that filters the program and dispatches the follow-up message through the full framed-conversation submission flow, guard `eventChoice` clarification recency and `framing.save` normalization, and add the quiet `Suggest questions` footer action beside `Add question`. This depends on Phase 2's `candidateIds` and `framingCondition.ts` helpers.

### Change Outline

```text
convex/execution/conversations.ts
  └── extract submitFramedMessage(ctx, args)     # shared by conversations.submit (:297) and framing.chooseEvent
        ├── stops blocked active turn (on delivery === "queue")
        ├── calls submitAuthorizedMessage(ctx, args)
        ├── clears queuePaused when !conversation.admissionFailure
        └── schedules internal.execution.conversations.pumpWorkbench

convex/framing.ts (chooseEvent atomic mutation)
  args: { runId, expectedRevision, candidateId, requestKey, delivery: "queue" | "steer", turnId?: Id<"agentConversationTurns"> }
  1. Look up framingRevisions by_run_and_key ("choice:" + requestKey) BEFORE expectedRevision:
     - if found and matches (candidateId, baseRevisionId / expectedRevision): return existing.revision (idempotent replay)
     - if found with conflicting candidateId or baseRevisionId: throw identity conflict
  2. Validate expectedRevision, original = alternativesRevisionId ?? current, selected candidate, and editable run state
  3. Start from current.content.questions (preserving post-choice analyst edits and added questions), resolve candidate membership against original via framingCondition.ts dropPredicateForChoice(selected.id), restore newly selected alternative questions from original.content.questions on Change if not already kept, and strip candidateIds from every retained/restored question
  4. saveFraming(..., requestKey: "choice:" + requestKey, eventBasis: { kind: "none" }, eventChoice)
  5. submitFramedMessage(ctx, { runId, requestKey, text: `I meant the ${selected.label}.`, delivery, turnId })
```

```text
convex/domain/
├── framingCore.ts                            # :141 recency guard (cited message observed revision >= eventChoice revision); framing_analyst_conflict rejects unresolved_event while eventChoice active; :506-518 load alternativesRevisionId for clarifiedRevisionId; prepareFramingSave normalizes/strips candidateIds from baseline before contentHash
└── framingEditAuthority.ts                   # align analyst conflict / edit authority with v20 unresolved_event & candidateIds

src/components/workspace/start/
├── connected-start-workspace.tsx             # pass requestKey, delivery ("queue" | "steer"), activeTurnId to chooseEvent; wire onSuggestQuestions -> conversations.submit; render "Only for A or B" via framingCondition.ts
├── start-screens.tsx                         # add quiet "Suggest questions" Button beside "Add question" in .chat-question-actions (:1207-1236) guarded by unlaunched + Workbench idle + logicalCount < questionLimit
└── program-slots.ts                          # deduplicate multi-candidate questions so programSlots / programLabels emit unique React keys and labels
```

Footer button layout change in `src/components/workspace/start/start-screens.tsx:1207-1236`:

```diff
  <div className="chat-question-actions" data-labeled-actions={!hasQuestions || undefined}>
      {onAddRequest && (
          <Button variant="ghost" size="sm" id={addButtonId} ...>
              <Icon iconNode={PlusSignIcon} size={16} />
              <span className={hasQuestions ? "hidden sm:inline" : undefined}>Add question</span>
          </Button>
      )}
+     {onSuggestQuestions && canSuggestQuestions && (
+         <Button
+             variant="ghost"
+             size="sm"
+             aria-label="Suggest research questions"
+             title={addUnavailableReason ?? "Suggest research questions"}
+             disabled={busy || Boolean(editing) || Boolean(addUnavailableReason)}
+             onClick={onSuggestQuestions}>
+             <Icon iconNode={AiChat02Icon} size={16} />
+             <span className={hasQuestions ? "hidden sm:inline" : undefined}>Suggest questions</span>
+         </Button>
+     )}
  </div>
```

- **Tests (`RED -> GREEN`):**
  - Atomic `framing.chooseEvent` (`workbench-framing-candidates.test.ts`): initial choice + message admission; `Change` switch *after* editing a common question and adding a new analyst question (preserving both edits and multi-candidate `["c1", "c2"]` while restoring the newly selected candidate's questions with `candidateIds` stripped); identical `requestKey` retry returning existing revision without duplicate message/turn; conflicting `requestKey` reuse rejected; choice submitted while Workbench has a **blocked active turn** stops the blocked turn, clears `queuePaused`, and admits the choice message once; `delivery: "steer"` during an active turn; filtered revision surviving a subsequent failed turn.
  - Authority & recency (`workbench-framing-attribution.test.ts`, `workbench-framing-projection.test.ts`): `framing.save` strips caller-supplied or orphaned `candidateIds` before `contentHash`; older queued/steered message cannot clear a newer `eventChoice`; follow-up `analyst` save clears `eventChoice` and links `clarifiedRevisionId` via `alternativesRevisionId`.
  - Start UI (`connected-start-workspace.test.tsx`, `start-screens.test.tsx`): one-click popover selection invokes `chooseEvent` with no confirmation strip or composer mutation; `Suggest questions` visibility, accessible name (`aria-label="Suggest research questions"`), visible icon in the nonempty mobile state with a free slot, disabled guards (unlaunched, idle, `logicalCount < questionLimit`), and submission via `conversations.submit`; `"Only for A or B"` scope chip and deduplicated `programSlots` / `programLabels` keys.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-candidates.test.ts src/__tests__/convex/execution/workbench-framing-attribution.test.ts src/__tests__/convex/execution/workbench-framing-projection.test.ts src/__tests__/components/workspace/connected-start-workspace.test.tsx src/__tests__/components/workspace/start-screens.test.tsx` — verifies atomic `chooseEvent`, blocked-turn admission, recency guard, `framing.save` normalization, `Suggest questions`, and multi-candidate UI deduplication.
- [x] `pnpm typecheck && pnpm lint` — verifies strict TypeScript across `src/` and `convex/` plus `@/` import rules and Biome lint.

#### Manual Verification

- [x] Capture before/after desktop and mobile browser screenshots of the Start workspace card (`Suggest questions` beside `Add question` in the footer, multi-candidate `"Only for A or B"` scope chip, and one-click candidate popover selection without touching composer text) to verify existing layout hierarchy, keyboard focus, and visual restraint per `AGENTS.md` Existing-Surface Preservation.

The independent code reviewer approved the desktop (1280 × 800) and mobile (390 × 844) interactions after checking one-click selection, keyboard selection and Escape, focus return, preserved composer text, and the shared question count. At widths of 320 and 390 pixels, both empty-card actions were individually tappable. Backend and connected-component tests cover replay, stale turns, preserved analyst deletions and request-key collisions.

## Phase 5: ✅ Harden automated Pi reviewer retries, journal replay, and pin-compatible `scenarioDigests`

Add terminal `failed_reserved` accounting in Convex, classify HTTP and OpenAI Responses API errors upfront with buffered stream retries across both `investigation` and `compaction`, make journal restart replay-safe on terminal and exhausted failures, and add pin-compatible `scenarioDigests` to reviewer navigation.

### Change Outline

```text
convex/
├── schema.ts                                 # qualificationAnalysisAttempts.status: "reserved" | "settled" | "failed_reserved" + sanitized failureDiagnostic (including disposition & consecutiveRetryCount)
├── qualificationCampaigns.ts                 # + internalMutation recordAnalysisFailure; + inspectAnalysisAttempt(lotId, attemptKey) for lost-ack reconciliation; harden settleAnalysis bidirectional guards (both receipt-based and legacy cost-based paths)
└── execution/
    └── fixtureQualificationInspection.ts     # export hash-verified published assistant reply text for newly captured lots

scripts/evaluations/workbench-browser/
├── campaign-review.ts                        # classifyProviderReviewError(); buffer streamFunction events (investigation + compaction); bounded 2-retry loop under fresh attemptKey; reconcile lost failure acks via inspectAnalysisAttempt; pin-compatible scenarioDigests context gate
├── journal.ts                                # record analysis_failed { disposition: "transient" | "terminal", consecutiveRetryCount }; replay skips transient only when followed by retained success or remaining budget; stops on terminal/exhausted; un-reconciled unknown stays blocked
└── campaign-assessment.ts                    # build deterministic scenarioDigests from evidenceHash-verified frozen files (unavailable excerpt on older archives lacking body text)
```

State transitions on `qualificationAnalysisAttempts`:

```text
                    ┌─ settleAnalysis (valid receipt / legacy cost) ─▶ settled (identical replay = no-op; conflict = throw)
reserved ───────────┤
 (crash stays here  └─ recordAnalysisFailure ────────────────────────▶ failed_reserved (reservationMicros kept; zero refund;
  -> reserveAnalysis                                                     stores disposition + consecutiveRetryCount;
  blocks campaign)                                                       identical diagnostic = no-op; settleAnalysis = throw;
                                                                         reserveAnalysis permits fresh attemptKey in mandate)
```

Buffered stream retry, lost-acknowledgement reconciliation, and journal replay in `campaign-review.ts` / `journal.ts`:

```text
onRestart(journal, lotId):
  if last entry is analysis_started (status === "unknown") and !existsSync(responsePath(attempt)):
    convexAttempt = inspectAnalysisAttempt(lotId, attemptKey)
    if convexAttempt?.status === "failed_reserved" && convexAttempt.failureDiagnostic:
      journal.recordAnalysisFailure(bound, convexAttempt.failureDiagnostic) // reconcile lost local ack
    else:
      stop fail-closed ("Analysis outcome unknown; redispatch blocked")
  // Normal replay: skip transient failures followed by retained completed responsePath or remaining retry budget;
  // stop with zero new dispatch if ending on terminal failure or consecutiveRetryCount >= 2.

streamFunction(model, context, options)
  for retry = 0..2:
    reserve(fresh attemptKey) -> journal analysis_started -> Convex reserveAnalysis
    buffer every provider stream event in memory until stream completes or errors
    if completed without error:
      write responsePath(attempt) -> journal analysis_finished -> settleAnalysis -> journal analysis_settled
      yield buffered events to Pi Agent and return
    classifyProviderReviewError(error, phase):
      if local post-response persistence/decode error:
        NEVER retry (stop immediately)
      recordAnalysisFailure(attemptKey, diagnostic + disposition + retryCount) -> journal analysis_failed(disposition, retryCount)
      if disposition === "terminal" or retry === 2 or nextDelay exceeds remaining mandate time:
        stop immediately with typed reason (zero further dispatch)
      sleep(Retry-After or 1s / 3s) and continue with fresh attemptKey
```

- **Pin compatibility for `scenarioDigests`:** Include `scenarioDigests` in `campaign-review.ts` `context` only when `!retained || Object.hasOwn(retained.context, "scenarioDigests")` (matching the existing `exchangeNavigation` guard so pinned historical missions pass `assert.deepEqual(retained.context, context)`). On older frozen lots whose `published-backend.json` has only `bodyTextId` / `contentHash`, emit an explicit unavailable-excerpt marker while keeping all framing fields and file pointers intact.
- **Tests (`RED -> GREEN`):** Extend `qualification-review.test.ts`, `qualification-campaign.test.ts`, `qualification-campaign-reviewer.test.mjs`, and `qualification-campaign-evidence.test.mjs` covering:
  - `settleAnalysis` identical `"settled"` replay (lost-ack recovery) succeeding, conflicting settlement rejected, `"failed_reserved"` rejected with zero refund across both receipt-based and legacy cost-based settlement branches;
  - `recordAnalysisFailure` idempotent on matching diagnostic, rejecting `"settled"`, keeping `reservationMicros` charged;
  - `"reserved"` crash row still blocking `reserveAnalysis` with `"Prior analysis dispatch outcome unknown"`;
  - buffered mid-stream transient errors (`503`, `429` rate-limit with `Retry-After`, SSE `stopReason: "error"` `server_error`, socket EOF) retrying up to 2 times under fresh `attemptKey`s without mutating Pi session messages or breaking `compaction` calls;
  - terminal errors (`400`, `401`, `429 insufficient_quota`, `context_length_exceeded`, mandate abort) and local post-response persistence errors stopping immediately with zero retries;
  - journal restart and lost failure-ack recovery: drop the local `analysis_failed` write after `recordAnalysisFailure` commits in Convex (with no `responsePath`), then restart — verify `inspectAnalysisAttempt` reconciles the local journal with one charged reservation, zero second dispatch on a terminal failure, safe continuation on a transient failure with remaining budget, stop on an exhausted 2-retry sequence, and continued fail-closed blocking when Convex still holds `"reserved"`;
  - `scenarioDigests` digesting verified frozen files, preserving existing pin `assert.deepEqual`, and marking reply excerpts unavailable on legacy archives lacking body text.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/qualification-review.test.ts src/__tests__/convex/execution/qualification-campaign.test.ts` — verifies `failed_reserved` transitions, bidirectional settlement/failure guards, zero refund, and crash lock.
- [x] `node --experimental-strip-types --test src/__tests__/config/qualification-campaign-reviewer.test.mjs src/__tests__/config/qualification-campaign-evidence.test.mjs` — verifies error classification, buffered stream retries (`investigation` + `compaction`), replay-safe journal restart, and pin-compatible `scenarioDigests`.
- [x] `pnpm agent-skills:check && pnpm docs:check && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test` — full repository verification gate across all five phases (run `pnpm build` once at completion after all application changes stabilize).

#### Manual Verification

None.

The frozen lot yielded nine verified framing digests and 82 unchanged model-exchange pointers. Its nine exports predate published-reply capture, so those excerpts are explicitly unavailable. Fresh final snapshots export the complete published reply through scoped, hash-verified pagination. The historical lot remains open and live v20 semantic quality awaits separate qualification.

## Verification record

Before the independent review on December 5, 2026, the offline suite passed all 272 protocol tests and all 3,862 application tests across 370 files. Both TypeScript projects, lint, formatting, skill packaging, documentation and design consistency checks, the test-duplication check and the production build passed.

Before the corrections, the retained chronology case published immediately after a new read, a shared question appeared in multiple positions, and the review runner stopped at the first transient failure. Focused tests reproduced each behavior before its fix. Later integration checks caught a Sources completion path that clipped grouped repair paths before the native byte check. The repaired path retains the complete diagnostic and rejects an oversized wrapped response. A simulated disk failure after a successful reviewer response also verified that restarting keeps the original reservation and dispatches no second request.

The local Convex watcher applied the changes. A read-only lookup returned the retained settlement for the historical lot. Documentation review updated the technical contract and roadmap in place, including the distinction between deterministic implementation coverage and live semantic qualification.

<!-- Outcome receipt: project agentic-resilience-workbench, sender Codex, event validation-complete, key framing-v20-qualification-corrections-1b679c44, base 1b679c44, message 1378, receipt ~/.local/state/agent-stack/notify/8df65445e2cc66c09470d78a6b16619dde83590e7f65cf2a2a356d011d6b30f7.json -->

## Independent review corrections

The server records whether each new user delivery came from an event selection or typed text. Native generation receives neutral wording for a selection. Its label can acknowledge the chosen candidate but cannot supply a URL, authorize a research control or become a Sources instruction after launch. A confirmed choice continues to protect discarded questions on later writes. An earlier message in the same turn cannot supersede it. The queue test exercises the real admission pump after checking transaction rollback and idempotent scheduling.

Public and unresolved framing each trigger one correction when an adopted search contains a competing lead, even with zero subsequent readings. A documentary acquisition following an ordinary steer is also reconciled. The correction fingerprint stays in server-side adoption state. The qualification export follows the published turn, checks dossier ownership, pages the text, and verifies the digest before including it in the scenario evidence.

Reviewer replay now requires a successful terminal response before retaining a new stream. A known provider failure consumes its reservation and a retry receives a fresh attempt. Lost failure acknowledgements reconcile against the backend. Final status stores classified codes and hashes opaque identifiers. Historical pins without scenario digests retain their original bytes and replay without dispatching again.

In the offline near-capacity case, a framing save and 127 adopted readings provided 1,131,310 bytes of operation results. The chronology projection completed in 13 ms in the in-memory Convex harness and its summary was under 1 KiB. On the historical nine-scenario evidence snapshot, four local navigation reads took 14–41 ms without digests and 20–62 ms with digests. Serialized navigation grew from 8,760 to 39,289 bytes. These timings describe local fixtures and disk cache behavior.

At 320 × 667 pixels, the browser opened the shared-candidate example and sent wheel input over the program card. The test verified both the suggestion button and the shared-event control entered the viewport and the document fit horizontally.

A historical replay fixture reproduced an invalidly labelled response settling its original reservation and opening another. Live dispatch, retained replay and journal reconciliation now require HTTP 200 with the event-stream media type. Restart leaves the original reservation and invalid archived bytes intact. The real local Convex export reassembled a 2,900-byte published reply and matched its SHA-256 digest after the watcher applied the backend changes.

The aggregate suite exposed a duplicate turn read during reply publication. Publication now checks the turn already loaded by the mutation. Both native reply adoption and correction pass the existing 38 KiB transaction-budget regression. The independent code reviewer inspected both recovery paths and the publication guard and reported no blocker. Invalid media type during completed-journal reconciliation was verified by inspection of its shared validator. The retained replay regression exercises an invalid archived record at runtime.

Final verification on December 5, 2026 passed the repository aggregate on the corrected tree, including 272 protocol tests, 3,881 application tests across 370 files and the production build. The test duplication check and patch whitespace check passed. The live paid v20 qualification remains a separate decision.

<!-- Outcome receipt: project agentic-resilience-workbench, sender Codex, event validation-complete, key framing-v20-independent-review-corrections-1b679c44, base 1b679c44, message 1381, receipt ~/.local/state/agent-stack/notify/a27aab9d35f84df52e8972ee7c24321c2e48522ba64b6271dec91acd33fa9c2c.json -->

### Follow-up on native tool guidance and reviewer retries

All four v20 framing projections now use the v16–v19 economic-rationale guidance. Offline SDK calibration replaced 51 v20 keys and preserved all 2,186 earlier active profiles, 1,937 retained profiles and the catalogue revision. For an HTTP 200 event stream, the standard provider retry message now yields a transient failure when its error has no code and its type is absent or generic. An unknown SSE code remains terminal even alongside a transient error type. The mock-provider campaign exercised three separately reserved attempts on repeated eligible failure.

Both defects were reproduced before correction. The three affected suites passed all 71 tests, both TypeScript projects passed, and independent manual review approved both changes. The local Convex watcher applied the final backend files.

<!-- Outcome receipt: project agentic-resilience-workbench, sender Codex, event validation-complete, key framing-v20-description-codeless-sse-1b679c44, base 1b679c44, message 1383, receipt ~/.local/state/agent-stack/notify/e1e65700b5e0a35b918936d4efb492797b4538f21a68ee186a0bc040e88e5e54.json -->

## Open Questions

None.
