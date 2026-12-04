---
type: design-tdd
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b197014f2d570c6636c597baf1f8a93bdfb98ad0"
flow: tdd
---

# Framing v19 Qualification Corrections

Inputs: [request](01-request-qualification-corrections.md), [research](03-research-qualification-corrections.md).

## System Design

Five design areas settled one decision at a time:

| # | Area | Status |
| --- | --- | --- |
| A | Deterministic chronology and post-save publication guard | Settled |
| B | Workbench v20 framing schema, Zod 4 source, and `unresolved_event` contract | Settled |
| C | Multi-issue refusal transport, diagnostics, and `research-methods-v11` alignment | Settled |
| D | Automated Pi reviewer transient-error resilience and evidence navigation | Settled |
| E | Candidate event selection through conversation & `Suggest questions` | Settled |

### A. Publication refuses un-reconciled chronology once while tools stay open

Today `competingLeadAdvisory` runs only on `basis.kind === "open"`, `readWorkbenchReplyState` checks only `framing_program_required`, and `completeResponseControl` disables all tools (`toolAvailability: null`) during a correction pass. An agent can therefore read new documents after saving `adjust_framing`, ignore newer or undated search leads, or save an early `public` basis without any deterministic check before publication.

```mermaid
flowchart TD
    AF[adjust_framing: unresolved_event or public] -->|non-blocking| ADV[unread_competing_leads advisory]
    PR[preparePiReply -> workbenchReplyPreparation] --> RW[readWorkbenchReplyState: tools stay open]
    RW -->|v20+ editable framing, post-save read or competing facts, unseen fingerprint| REF[correctCompletion: framing_chronology_review_required + fingerprint]
    REF -->|strip fingerprint before model prompt; read leads or update adjust_framing| PR
    RW -->|clean or fingerprint already refused| RC[readResponseFacts + completeResponseControl]
```

Four coordinated rules replace that gap for Workbench v20+:

- **Advisory coverage (`adjust_framing`, non-blocking):** Extend `competingLeadAdvisory` (`convex/domain/framingCore.ts`, `convex/framingAdvisories.ts`) so v17–v19 retain `"open"` behavior unchanged while v20+ runs on both `unresolved_event` and `public` saves, comparing leads and readings against `framingConditionalReferences` or `framingPublicReferences` through `competingLeadFacts`. When `unresolved_event` has `candidates: []`, `competingLeadFacts` does not vacuously flag already-read non-candidate background context as newer; it distinguishes unread search leads from already-read context.
- **One-shot completion gate (`preparePiReply` → `workbenchReplyPreparation` → `readWorkbenchReplyState` → `correctCompletion`, tools open):** Workbench uses `nativeConversation: true` (`textCompletion`), not `submit_completion`. On v20+ editable framing turns (`version >= 20 && !run.fixedFramingRevisionId && !preservesFraming && !confirmationOnly`) with an in-turn committed `adjust_framing` (`unresolved_event` or `public`), build one bounded chronology projection over adopted, instruction-authorized observations across all documentary bindings (`read_public_context`, `acquire_document`, and `read_in_context`), ordered by monotone `readOperationCause(...).sequence` (not wall-clock `completedAt`). Compute a state fingerprint from `{ revisionId, postSaveReadRequestIds, competingFacts }` covering (1) documentary reads sequenced after the latest committed `adjust_framing`, and (2) `unread`, `undated`, or `uncited` newer entries returned by `competingLeadFacts`. Persist `fingerprint?: v.string()` on `completionFeedbackValidator` (`convex/execution/operationContracts.ts`) / `agentInvocations.correction` (`convex/execution/tableValidators.ts`), keep `fingerprint` on the invocation record for the one-shot lookup only, project only `{ code, issues }` into the `invocation_refused` history event observation (`convex/execution/invocationResponseAdoption.ts:268` / `convex/execution/journal.ts:411`), and strip `fingerprint` before model prompt serialization (`convex/integrations/piMission.ts:1804` and `renderCompletionToolRefusal`). Check prior refusals at finalization via a bounded `by_mission` query on `agentInvocations`. If the fingerprint has not been refused in this mission, return `{ kind: "correct", feedback: { code: "framing_chronology_review_required", issues, fingerprint } }` while keeping tools open. Reading another document or saving `adjust_framing` changes or clears the fingerprint; resubmitting on the same fingerprint passes on the second attempt as a bounded opportunity to reconcile (without deadlocking or forcing an empty revision).
- **Response-control facts (`readResponseFacts`):** Project compact, bounded, deduplicated chronology summaries (reconciled date/precision, advisory summary, and post-save ordering relative to the latest committed revision — never raw `DocumentDates` arrays or full `factsJson` per operation) into `factsJson` (`convex/responseControlCore.ts`) so long framing turns stay safely within `RESPONSE_CONTROL_LIMITS.inputBytes` (32 KiB) even while `DEFAULT_RESPONSE_CONTROL_POLICY.enabled` remains `false`.
- **Durable scope guidance (`event-chronology.md`):** State in `agent-skills/workbench-framing/references/event-chronology.md` that transient execution status (such as unread leads) does not belong in persisted `content.scope` and that post-save reads affecting scope or event status must be reconciled before completing.

**Rejected alternatives:**

- Hard-blocking `submit_completion` until every newer search lead is read and `adjust_framing` re-runs after every read: forces reads on off-topic search hits and empty revision bumps when a verification read changes nothing.
- Relying on LLM `responseControl` alone: removes tools (`toolAvailability: null`), cannot read missing documents or fix persisted `content.scope`, and adds an extra LLM call per turn when enabled.
- Regex checks against `"not yet read"` prose in `content.scope`: brittle across phrasings and unnecessary once post-save reconciliation is enforced structurally.

### B. Workbench v20 uses one Zod 4 schema with end-to-end `unresolved_event` and per-question `candidateIds`

Today `adjust_framing` is declared with Convex `v.*` validators (which have no `.describe()` method), so `convexToZod` produces mute draft-7 JSON Schemas for Pi. Its open-event contract also uses `kind: "open"` and splits question assignment across `commonQuestionIds` and `candidates[].questionIds` under an "exactly once" partition rule. That partition rule caused the documented CCC defect (`.agents/artifacts/framing-structural-corrections/03-research-framing-structural-corrections.md:432`, `.agents/artifacts/framing-structural-corrections/04-design-discussion-framing-structural-corrections.md:32`), and v16's fix (grouping several publications under one candidate) still cannot express a question valid for two out of three distinct events.

```text
Zod 4 schema (.describe() + zid())
  ├── zodToConvex() ────────────────▶ Convex inputValidator (runtime validation)
  └── z.toJSONSchema(draft-7) ──────▶ Pi tool parameters (descriptions preserved)

Workbench v20 framing shape (tool input = framingRevisions = context projection):
  content.questions[]: { id, shortLabel, text, rationale, candidateIds?: string[] }
  eventBasis (when unresolved): { kind: "unresolved_event", activityExcerpt, eventPhrase, candidates: [{ id, label, basis/references }] }
```

Three design rules define Workbench v20 (`definitionVersion = 20`) while keeping historical versions v1–v19 byte-stable and intact:

- **Tier-1-safe Zod 4 schema source with verified parity:** Keep pure Convex `v.*` validators in Tier-1-reachable contract modules (`framingContracts.ts`, `workbenchContracts.ts`) so `scripts/check-execution-boundaries.ts` (`piControl.ts` Tier 1 import prohibition on `zod` and `convex-helpers/server/zod4`) passes untouched. Keep `legacyFramingQuestionValidator` / `legacyFramingContentValidator` (without `candidateIds`) and `uncertaintyMethod` byte-stable for all v4–v19 tool inputs and pinned `piInputProfiles.json` keys. Define the v20 `adjust_framing` Zod 4 schema (`.describe()` + `zid()` + `z.strictObject()`) in a dedicated non-Tier-1 module (`convex/domain/framingModelSchema.ts`) consumed by `workbenchAgent.ts` and `modelInput.ts`; carry an optional `inputZodSchema?: z.ZodType` on `AgentToolProjection` (`agentDefinition.ts`) and `AgentGenerationInput["operations"][string]` (`executionProtocol.ts`, using its existing type-only `zod` import), forward it through `agentToolSchemas` (`agentDefinition.ts:288`), and have `agentOperationInputSchema` (`modelInput.ts:304`) serialize `operation.inputZodSchema` directly instead of round-tripping through `convexToZod` (preserving authored `.describe()` on both ordinary fields and `zid()` fields inside `modelInputSchema`'s `override`); derive both framing-state shapes (`initial`, requiring explicit `eventBasis` and `activityExcerpt` for `unresolved_event`, vs `established`, permitting `{ kind: "unresolved_event" }` carry-forward, matching `workbenchAgent.ts:196`) from that described schema, then apply Zod 4 object masks for single-message (`.omit({ expectedRevision: true, messageId: true })`) and multi-message (`.omit({ expectedRevision: true })`, retaining described `messageId`) turns (all four combinations); register v20's canonical `adjust_framing` branch in `operationInputValidator` and documentary capabilities explicitly; and enforce structural parity between `zodToConvex(v20Schema)` and the Tier 1 Convex validator via a unit test.
- **Per-question `candidateIds?: string[]` end-to-end (explicitly superseding `01-request`'s scalar `candidateId` to support questions valid for two of three distinct candidate events):** Add optional `candidateIds: v.optional(v.array(v.string()))` to v20 `framingQuestionValidator` (`framingRevisions.content`, v20 `operationInputValidator`, and v20 tool input) and remove `commonQuestionIds` and `candidates[].questionIds` from v20 tool input and v20 stored `unresolved_event` candidates. Omitting `candidateIds` marks a question common; supplying a non-empty list of unique IDs that each exist in `eventBasis.candidates` restricts the question to those candidates (an empty array is invalid). Per-question formatting and the Start card render multi-candidate scope as `"Only for A or B"` (disjunction of candidate labels), while `programSlots` / `programLabels` deduplicate multi-candidate questions so no duplicate React keys or labels appear. On analyst manual edits (`framing.save`), `prepareFramingSave` normalizes and strips `candidateIds` authoritatively from `baseline` (preserving `baseline`'s `candidateIds` only when `baseline.eventBasis.kind === "unresolved_event"`, `scope` is unchanged, and `q.text` is unchanged; stripping caller-supplied or orphaned `candidateIds` otherwise) before computing `contentHash`. When a candidate is selected or switched via `Change` (`framing.chooseEvent`), membership is resolved from `original` (`alternativesRevisionId`): a question is dropped if and only if it carries `candidateIds` and none of its `candidateIds` equals the chosen candidate ID (so `["c1", "c2"]` is kept when `c1` is chosen); all retained and restored questions strip `candidateIds`. Both `chooseEvent` and `framing_analyst_conflict` (which also rejects `eventBasis?.kind === "unresolved_event"` while `eventChoice` is active) apply this shared predicate via `convex/domain/framingCondition.ts`.
- **End-to-end `kind: "unresolved_event"` with centralized historical compatibility:** Workbench v20 writes and projects `kind: "unresolved_event"` across `adjust_framing` input (including `{ kind: "unresolved_event" }` carry-forward), `framingRevisions.eventBasis`, `framingWriteReceipt.eventBasis` (`savedFramingReceipt` / `framingTurnReceipt`), `workbenchContext`, and `sourcesAgent` (normalizing historical `candidateId` and v20 `candidateIds` cleanly). Historical v1–v19 definitions, `operationInputValidator`, `uncertaintyMethod`, and stored `"open"` revisions stay valid and replayable; `convex/domain/framingCondition.ts` centralizes compatibility predicates (`supportsFramingUncertainty` for v16–v20 shared documentary capabilities vs `supportsUnresolvedEventContract` for v20-only dispatch), per-question candidate lookup, and `"Only for ..."` formatting across all downstream consumers (`framing.ts`, `workbench.ts`, `sourcesAgent.ts`, `convex/domain/researchContext.ts`, `framingCore.ts`, `framingProvenance.ts`, `workbenchContext.ts`, `workbenchAgentOperations.ts`, `connected-start-workspace.tsx`, `start-screens.tsx`, and `program-slots.ts`). Introduce `v20UncertaintyMethod` for `workbenchV20Definition` without mutating v16–v19's `uncertaintyMethod`.

**Rejected alternatives:**

- Single scalar `candidateId?: string` on `content.questions[]`: reproduces the "exactly once" limitation whenever one question applies to two out of three distinct candidate events.
- Folding question-candidate links into stored `eventBasis.candidates[].questionIds` and projecting back on read: adds a bidirectional translation layer and leaves two active shapes for v20.
- Silently translating input `"unresolved_event"` to stored `"open"`: splits the vocabulary between tool input, receipts, and state projections.
- Keeping a separate path-to-description lookup table in `modelInput.ts`: duplicates schema structure outside the validator source.

### C. The shared execution harness unifies all validation refusals on `issues[]` and aligns `research-methods-v11`

Today `executionError(code, issues)` emits an array and `completionFeedbackValidator` preserves `issues[]`, while `executionFailureValidation` truncates to `issues[0]` and `preparedSubmissionValidator`, `requestInputValidator`, and `operationRefusalValidator` store a singular `validation` field. Four catch blocks duplicate refusal assembly, `persistOperationRequest` and `sourcesAgent.pin` drop validation on `pin` failures, `sourcesAgent.ts:807` inspects `ConvexError.data.issues` directly, and both `resolveFeedbackFailure` and `prepareWorkbenchFraming` fail fast on the first defect.

```text
executionError(code, issues) / operationInputFeedback(schema, value)
  ──▶ convex/execution/errors.ts (single bounded extractor + refusal builder)
  ──▶ preparedSubmission / requestInput / operationRefusal / completionFeedback: issues?: ValidationFeedback[]
  ──▶ refusalIssues(outcome) [reads legacy validation on historical rows]
  ──▶ journal.ts + agentDefinition.ts (renders one "Repair <path>: <expected>" line per issue)
```

Four rules resolve these defects across all registered agents:

- **Single harness owner (`convex/execution/errors.ts`, `convex/resourcePolicy.ts`):** Define one canonical `MAX_VALIDATION_FEEDBACK_ISSUES` policy constant in `convex/resourcePolicy.ts`. Replace `executionFailureValidation` with a bounded multi-issue extractor (`executionFailureIssues`) and shared refusal builder used across every producer and caller: Workbench (`workbenchAgentOperations.ts:65`, `workbenchPublicContextActions.ts:547`), Sources (`sourcesAgent.ts:807`, `sourcesMissionActions.ts:114, 132`, and direct singular return in `convex/sources/examineContributions.ts:202`), `operations.ts` (including `persistOperationRequest` and scheduled documentary refusal at `:1214`), `piInvocation.ts` (`:120, 206`), and `invocationResponseAdoption.ts`.
- **Single active write format (`issues[]`) with read-only historical fallback:** Write only `issues?: ValidationFeedback[]` on all new refusals across `preparedSubmissionValidator`, `requestInputValidator`, `operationRefusalValidator` (`convex/execution/executionProtocol.ts:395-503`), and `completionFeedbackValidator` (`convex/execution/operationContracts.ts:154`), with zero dual-writing of `validation`. Retain optional `validation?: ValidationFeedback` on persisted table validators solely to read pre-existing database rows through one `refusalIssues(outcome)` helper used by `journal.ts` (structured `{ issues }` projection) and `agentDefinition.ts` (`"Repair <path>: <expected>"` rendering). Update existing test suites (~11 files) that assert `.validation` to assert `.issues`.
- **Single-pass validation and actionable diagnostics:** Extend `resolveFeedbackFailure` (`convex/execution/operationContracts.ts`) to collect bounded independent schema errors per object and array, and update `prepareWorkbenchFraming` (`convex/domain/framingCore.ts`, `convex/domain/framingProvenance.ts`) to collect all independent framing defects in one pass (activity/scope anchor, `eventPhrase`, `candidates`, `candidateIds`, references, forbidden rationale substrings, and `framing_question_capacity`). Replace all six bare `executionError("framing_event_basis_invalid")` throws with explicit `{ path, expected }` entries, quote offending values, valid `candidates[].id` options, and matched rationale substrings, and replace `"Quote..."` wording in v20 diagnostics (`framingProvenance.ts` and `v20UncertaintyMethod` in `workbenchAgent.ts`, leaving historical v16–v19 `uncertaintyMethod` byte-stable) with `"without surrounding quotation marks"`.
- **Method alignment (`research-methods-v11`):** Update `agent-skills/workbench-framing/SKILL.md`, `references/event-chronology.md`, and `examples/worked-cases.md` and publish `research-methods-v11` via `scripts/sync-agent-skills.ts`: clarify `public` vs `analyst` vs `unresolved_event`, keep newer non-workflow financial or valuation commentary as economic context rather than a candidate event, forbid transient execution state in `content.scope`, and instruct Workbench to rebuild the program for the identified event up to `questionCapacity` after analyst identification (UI choice or free text).

**Rejected alternatives:**

- Dual-writing `validation: issues[0]` alongside `issues[]` on new refusals: duplicates data in storage, `journal.ts`, and model-rendered JSON (`agentDefinition.ts`).
- Writing `validation` for one error and `issues` for two or more: introduces cardinality-based branching across every producer, consumer, and model payload.
- Concatenating multiple errors into one `validation.expected` string: loses structured per-field `path` and diverges from `completionFeedbackValidator`.

### D. Automated Pi reviewer classifies provider errors upfront and navigates via per-scenario digests

Today a single mid-stream OpenAI error (`stopReason: "error"`, observed on attempt 44 of `framing-dated-v19-20261204b`) leaves `qualificationAnalysisAttempts` in `status: "reserved"` (`convex/qualificationCampaigns.ts:606-630`), which blocks every subsequent `reserveAnalysis` call in the campaign (`"Prior analysis dispatch outcome unknown"`) and discards the in-memory Pi session. Separately, `campaignReviewNavigation` (`scripts/evaluations/workbench-browser/campaign-assessment.ts:349-428`) exposes no per-scenario framing digest, forcing Pi into 200 sequential tool calls and 203k prompt tokens across 9 scenarios.

```text
Provider failure (HTTP status / SSE error / socket or attempt timeout)
  ──▶ classifyProviderReviewError() [public OpenAI Responses API + HTTP taxonomy]
        ├── transient (408/409/429-rate-limit/5xx, SSE server_error/rate_limit_exceeded/overloaded, EOF/socket/attempt-timeout)
        │     ──▶ recordAnalysisFailure(status: "failed_reserved", reservationMicros kept)
        │     ──▶ journal analysis_failed (old attemptKey permanently closed)
        │     ──▶ bounded retry (max 2 consecutive, 1s/3s or Retry-After within mandate time) under fresh attemptKey
        ├── terminal (400/401/403/404/422, 429 insufficient_quota, SSE invalid_request/context_length/content_filter, mandate abort)
        │     ──▶ recordAnalysisFailure(status: "failed_reserved", reservationMicros kept)
        │     ──▶ stop immediately with typed reason (zero wasted retries)
        └── process crash / unrecorded dispatch
              ──▶ row stays status: "reserved" ──▶ fail-closed ("Prior analysis dispatch outcome unknown")
```

Three rules govern automated reviewer resilience and navigation:

- **Strict terminal failure status preserving fail-closed accounting (`convex/qualificationCampaigns.ts`, `convex/schema.ts`):** Add `"failed_reserved"` alongside `"reserved"` and `"settled"` on `qualificationAnalysisAttempts.status` and expose an internal mutation `recordAnalysisFailure` that transitions `"reserved"` → `"failed_reserved"` with sanitized diagnostic fields (`httpStatus`, `requestId`, `stopReason`, `errorCode`, `providerMessage`, `disposition: "transient" | "terminal"`, `consecutiveRetryCount`), plus a single-attempt lookup query `inspectAnalysisAttempt(lotId, attemptKey)` for lost-acknowledgement reconciliation. `reservationMicros` remains **fully charged** against `campaign.analysisAllocated` and `lot.analysisAllocated` (zero refund). Enforce both transition directions across both receipt-based and legacy cost-based settlement branches: `settleAnalysis` preserves identical `"settled"` replay as a no-op (preserving lost-acknowledgement recovery), rejects conflicting settlements, and explicitly rejects `"failed_reserved"` before any refund or write; `recordAnalysisFailure` rejects `"settled"` while staying idempotent on matching diagnostics for `"failed_reserved"`. Because `"reserved"` now strictly means in-flight or crashed with genuinely unknown dispatch outcome, `reserveAnalysis`'s existing `"Prior analysis dispatch outcome unknown"` lock remains intact for crashes while `"failed_reserved"` permits bounded retries under a fresh `attemptKey` within remaining mandate request, dollar, and time limits.
- **Upfront OpenAI/HTTP error classifier, buffered Pi stream retry seam, and replay-safe journal (`scripts/evaluations/workbench-browser/campaign-review.ts`, `journal.ts`):** Classify the full documented HTTP and OpenAI Responses API error surface in one pure classifier (aligned with `relay.mjs:634`), distinguishing provider/transport failures from local decode/persistence errors after an accepted response (which must never trigger a duplicate retry). Buffer stream events inside `streamFunction` until terminal completion or error so failed mid-stream attempts never yield partial chunks into Pi's `Agent` (covering both `"investigation"` and `"compaction"` calls uniformly without mutating `session.messages`). On retryable transient errors (`408`, `409`, `429` excluding `insufficient_quota`, `500`/`502`/`503`/`504`, transient SSE `stopReason: "error"` codes, and transient socket/EOF/per-attempt timeout errors), record `failed_reserved` + `analysis_failed` and retry up to 2 consecutive times (backoff `1s`/`3s`, or `Retry-After` on `429` if within remaining mandate time) using a fresh `attemptKey`. On terminal non-retryable errors (`400`/`401`/`403`/`404`/`422`, `429 insufficient_quota`, SSE `invalid_request_error`/`context_length_exceeded`/`content_filter`, mandate abort/deadline), record `failed_reserved` and stop immediately with a typed reason. During journal replay (`journal.ts` and `campaign-review.ts`), record each `analysis_failed` entry's disposition (`transient` vs `terminal`) and consecutive retry count for the logical call: if the local journal ends on an `"unknown"` `analysis_started` entry with no `responsePath(attempt)`, consult `inspectAnalysisAttempt(lotId, attemptKey)` in Convex—if Convex already committed `"failed_reserved"`, append the matching `analysis_failed` entry locally before applying replay rules, whereas if Convex still holds `"reserved"`, stay strictly fail-closed (`"Analysis outcome unknown; redispatch blocked"`). Advance `attempt` past `transient` failures only when followed by a retained `completed` `responsePath(attempt)` or remaining retry budget; if the journal ends on a `terminal` failure or an exhausted consecutive transient retry sequence, stop immediately without authorizing a fresh paid request.
- **Pin-compatible deterministic per-scenario navigation digests (`scripts/evaluations/workbench-browser/campaign-assessment.ts`, `campaign-review.ts`, `fixtureQualificationInspection.ts`):** Extend `campaignReviewNavigation` with `scenarioDigests` derived strictly from `evidenceHash`-verified frozen files (`agent-saved-framing.json`, `published-backend.json`, `captures-1.json`, `invocations-1.json`), and include `scenarioDigests` in review `context` only when `!retained || Object.hasOwn(retained.context, "scenarioDigests")` (matching the `exchangeNavigation` pin-compatibility guard so existing pinned missions never fail `assert.deepEqual(retained.context, context)`). Export hash-verified published assistant reply text for newly captured lots; on older frozen archives whose `published-backend.json` carries only `bodyTextId` / `contentHash`, represent the reply excerpt as unavailable while preserving all available framing fields and file pointers. `modelExchanges` pointers and mandatory primary-evidence consultation remain unchanged.

**Rejected alternatives:**

- Refunding `reservationMicros` on `stopReason: "error"`: risks silent budget overrun if the provider bills pre-error tokens.
- Reusing the same `attemptKey` across retries: violates journal idempotency and conflates two distinct provider dispatches.
- Adding one-off error checks per observed incident: leaves documented HTTP/OpenAI errors (`408`, `409`, `502`, `503`, `504`, `429 insufficient_quota`) misclassified until another paid run hits them.

### E. One-click atomic candidate selection and quiet `Suggest questions` footer action

Today `framing.chooseEvent` (`convex/framing.ts:120-198`) filters questions and records `eventChoice` without notifying Workbench, so question slots freed by dropping unselected branches remain unused unless the analyst manually follows up in chat.

```mermaid
sequenceDiagram
    participant Analyst
    participant UI as Start Card + Composer
    participant Mut as framing.chooseEvent (atomic)
    participant WB as Workbench (pumpWorkbench)
    Analyst->>UI: Click candidate (or Change)
    UI->>Mut: chooseEvent (runId, expectedRevision, candidateId, requestKey, delivery, turnId?)
    Mut->>Mut: Check by_run_and_key first -> saveFraming (choice:requestKey) -> submitAuthorizedMessage ("I meant the {label}.")
    Mut-->>UI: Immediate filtered program + eventChoice (persists even if turn fails)
    Mut->>WB: Schedule pumpWorkbench (queue) or steer active turn (steer)
    WB-->>Analyst: Complete program up to questionCapacity (clears eventChoice -> You clarified)
```

Four rules define candidate selection and question suggestion:

- **One-click atomic `framing.chooseEvent` (single mutation, zero confirmation strip):** Clicking a candidate in the Start card popover (including via `Change`) executes one analyst action with no confirmation banner and without touching any composer draft. Extend `framing.chooseEvent` in place (adding `requestKey`, `delivery: "queue" | "steer"`, and optional `turnId`) so one Convex transaction atomically (1) checks `framingRevisions` `by_run_and_key` for `choice:${requestKey}` *before* `expectedRevision`—verifying that the stored choice matches the incoming command (`candidateId` and `baseRevisionId` / `expectedRevision`) before returning the already-created revision on identical double-click/retry, and rejecting conflicting key reuse with an identity conflict (matching `framingCore.ts:121` and `conversations.ts:205`), (2) retains `current.content.questions` (preserving post-choice analyst edits and added questions) while resolving candidate membership and alternative restoration from `original` (`alternativesRevisionId ?? current`) via `framingCondition.ts`, stripping `candidateIds`, and persisting `eventChoice` via `saveFraming`, and (3) reuses the full framed-conversation submission behavior from `conversations.ts:297` (not bare `submitAuthorizedMessage` alone: stopping a blocked active turn, clearing `queuePaused` when permitted, recording `"I meant the ${selected.label}."` with `requestKey`/`delivery`/`turnId`, and scheduling `pumpWorkbench` so a choice submitted while Workbench is blocked is admitted to a subsequent turn instead of remaining queued). **Why a single mutation over client chaining:** a Convex transaction guarantees the filtered revision, conversation message, and `pumpWorkbench` scheduling commit together or not at all, ensures the analyst message observes the newly created `eventChoice` revision, and enforces idempotency at one server boundary instead of coordinating two client calls. If the subsequent Workbench turn fails or exhausts budget, the filtered program remains persisted.
- **Single clarification lifecycle with recency guard (`framingCore.ts:141` kept, `:506-518` broadened):** Keep `convex/domain/framingCore.ts:141` (clearing `eventChoice` on an `analyst`-basis save) guarded so only a cited analyst message whose observed framing revision at submission (`conversations.submit`) is at or after the current `eventChoice` revision can clear it (blocking stale queued/steered messages from erasing a newer click). At `framingCore.ts:506-518`, when `currentRevision.eventChoice` is present, load `alternatives = await ctx.db.get(currentRevision.eventChoice.alternativesRevisionId)` to verify `isCandidateOpenEvent(alternatives?.eventBasis)` and link `clarifiedRevisionId` to `alternativesRevisionId`. The brief transition from `You chose {label}` to `You clarified` after Workbench responds is accepted.
- **Quiet `Suggest questions` footer button (`start-screens.tsx:1207-1236`):** Add a quiet `Suggest questions` button beside the existing `Add question` button in the program card footer. It is available in all framing states (before and after an event choice, and when the event is already known) under the exact same guards as `Add question` (program not launched, Workbench idle) plus at least one free slot (`logicalCount < questionLimit`). Clicking it sends a standard analyst message through `conversations.submit` (no new turn-launch mechanism) and also serves to retry question generation if an automatic post-choice turn fails.
- **Skill alignment (`research-methods-v11`):** `agent-skills/workbench-framing/SKILL.md` instructs Workbench to complete the program for the identified event up to `questionCapacity` after any analyst identification (UI click or free text), and when asked to suggest additional questions *before* an event choice (where slots are shared across candidates), to orient suggestions toward common questions.

**Rejected alternatives (settled):**

- Confirmation strip above the composer (`"I meant {label} · Send / Cancel"`): adds unnecessary friction to a clear click.
- Optional follow-up "free slots" line (prior Option 2): splits one intent into two gestures and adds visual noise.
- Placing `Suggest questions` inside the `You chose` row: unavailable whenever the event is already known from the start.
- Placing `Suggest questions` below the question list: fragments program actions that belong together in the footer beside `Add question`.
- Chaining `chooseEvent` and `conversations.submit` from the UI: vulnerable to partial failure, double-click races, and split idempotency.
- Sending only a chat message without immediate pre-filtering: leaves unselected-candidate questions visible during the turn and unprotected if the LLM turn fails.

## Program Design

Implementation order follows dependency boundaries: **P1** shared multi-issue refusal transport (Area C) → **P2** `research-methods-v11` skill sync + Tier-1-safe Zod 4 schema, `unresolved_event`, `candidateIds`, `framingCondition.ts`, and `workbenchV20Definition` + profile calibration (Areas B & C) → **P3** chronology advisories, one-shot completion gate (`preparePiReply` → `readWorkbenchReplyState` → `correctCompletion`), and compact `readResponseFacts` (Area A) → **P4** `framingCore.ts` recency guard, `alternativesRevisionId` clarification linkage, `chooseEvent` switching, `framing.save` normalization, and Start/Sources multi-candidate consumers (Area E) → **P5** automated Pi reviewer `failed_reserved`, bidirectional settlement/failure guards, buffered stream retries, replay-safe journal, and pin-compatible `scenarioDigests` (Area D).

### File Map and Key Interfaces

```text
# P1 — Multi-issue refusal transport (Area C)
convex/resourcePolicy.ts                        + MAX_VALIDATION_FEEDBACK_ISSUES canonical cap
convex/execution/errors.ts                      + executionFailureIssues(error), buildOperationRefusal(code, issues)
convex/execution/executionProtocol.ts           + preparedSubmissionValidator, requestInputValidator, operationRefusalValidator write issues?: ValidationFeedback[] (legacy validation? read-only)
convex/execution/operationContracts.ts          + multi-issue resolveFeedbackFailure (bounded by MAX_VALIDATION_FEEDBACK_ISSUES)
convex/execution/journal.ts                     + refusalIssues(outcome) helper; project structured { issues } into operationContextObservation
convex/execution/agentDefinition.ts             + consume refusalIssues(outcome); render one "Repair <path>: <expected>" line per issue
convex/execution/operations.ts                  + persistOperationRequest and scheduled refusal (:1214) use buildOperationRefusal
convex/integrations/piInvocation.ts             + write issues[] instead of singular validation (:120, :206)
convex/execution/invocationResponseAdoption.ts  + adopt multi-issue refusal via shared builder
convex/domain/sourcesAgent.ts                   + remove direct ConvexError.data.issues inspection; use shared refusal builder
convex/sources/examineContributions.ts          + migrate direct singular validation return (:202) to issues[]
convex/sourcesMissionActions.ts, convex/workbenchPublicContextActions.ts, convex/domain/workbenchAgentOperations.ts
                                                + migrate executionFailureValidation callers and direct examineContributions return (:114) to executionFailureIssues / buildOperationRefusal

# P2 — research-methods-v11 + Workbench v20 Zod 4 schema, unresolved_event, candidateIds (Areas B & C)
agent-skills/workbench-framing/SKILL.md         + clarify public vs analyst vs unresolved_event; rebuild up to questionCapacity after identification; orient pre-choice "Suggest questions" toward common questions
agent-skills/workbench-framing/references/event-chronology.md
                                                + forbid transient execution state in content.scope; require reconciling post-save reads
agent-skills/workbench-framing/examples/worked-cases.md
                                                + align worked cases with v20 unresolved_event and candidateIds
scripts/sync-agent-skills.ts, package.json      + publish immutable research-methods-v11 into convex/integrations/agentSkillPackages.json (runs BEFORE v20 registration & calibration)
convex/domain/framingContracts.ts               + keep legacyFramingQuestionValidator / legacyFramingContentValidator byte-stable for v4–v19; add v20 framingQuestionValidator (candidateIds?: string[]) and kind: "unresolved_event" (pure Convex v.* for Tier 1)
convex/domain/framingModelSchema.ts (new)       + non-Tier-1 Zod 4 v20 adjust_framing schema (.describe() + zid() + z.strictObject()); parity-tested against Tier 1 validator
convex/domain/framingCondition.ts               + centralize supportsFramingUncertainty vs supportsUnresolvedEventContract, isUnresolvedEvent(), questionCandidateIds(), dropPredicateForChoice(), "Only for A or B" formatter across v20 and v1–v19 "open"
convex/integrations/modelInput.ts               + preserve authored .describe() on zid() fields inside z.toJSONSchema override
convex/domain/workbenchContracts.ts             + register canonical v20 adjust_framing branch in operationInputValidator without mutating v4–v19 branches
convex/domain/workbenchAgent.ts                 + nativeWorkbenchOperation derives all 4 schema combinations (initial vs established framing state x single- vs multi-message .omit({...}) masks); v20UncertaintyMethod (v16–v19 uncertaintyMethod frozen); update :758 to issues; register workbenchV20Definition (research-methods-v11)
convex/execution/agentCatalog.ts                + register v20 as active; retain v1–v19 definitions intact
convex/execution/agentAuthorityCatalog.ts       + currentVersions.workbench_v1 -> 20; retain v1–v19 authority
convex/integrations/piInputProfiles.json        + calibrate v20 profile entries after research-methods-v11 sync (v4–v19 unchanged)
convex/integrations/piInputProfileCatalog.json  + calibrate v20 catalog entries after research-methods-v11 sync (v4–v19 unchanged)
convex/domain/framingProvenance.ts              + single-pass independent defect collection; replace bare framing_event_basis_invalid with explicit { path, expected } + "without surrounding quotation marks"; savedFramingReceipt uses basis.kind
convex/domain/workbenchContext.ts               + project kind: "unresolved_event" and question.candidateIds for v20
convex/domain/workbenchAgentOperations.ts       + framingTurnReceipt supports unresolved_event alongside historical open
convex/domain/savedMaterialOperations.ts        + include v20 in supportsFramingUncertainty documentary capability predicate
convex/framing.ts, convex/workbench.ts, convex/domain/researchContext.ts, convex/domain/sourcesAgent.ts
                                                + consume framingCondition.ts helpers; unify Sources candidate projection across v20 + historical open

# P3 — Chronology advisories, one-shot completion gate, compact response-control facts (Area A)
convex/domain/framingAdvisories.ts              + extend competingLeadFacts to cover unresolved_event and public; guard candidates: [] against vacuous already-read flags
convex/framingAdvisories.ts                     + keep v17–v19 "open" unchanged; run competingLeadAdvisory on v20+ unresolved_event and public saves
convex/execution/operationContracts.ts, convex/execution/tableValidators.ts
                                                + add optional fingerprint?: v.string() on completionFeedbackValidator / agentInvocations.correction
convex/integrations/piMission.ts, convex/execution/invocationResponseAdoption.ts
                                                + keep fingerprint on invocation for one-shot lookup; project only { code, issues } into invocation_refused history observation (:268); strip fingerprint before serializing adopted.correction into model prompt (:1804) and renderCompletionToolRefusal
convex/domain/workbenchAgent.ts                 + readWorkbenchReplyState: v20+ editable-framing one-shot framing_chronology_review_required gate over adopted read_public_context + acquire_document + read_in_context ordered by readOperationCause(...).sequence, checking prior refusals via bounded by_mission query on agentInvocations (tools stay open)
convex/responseControlCore.ts                   + readResponseFacts emits compact, deduplicated chronology summaries within 32 KiB RESPONSE_CONTROL_LIMITS.inputBytes (DEFAULT_RESPONSE_CONTROL_POLICY.enabled stays false)

# P4 — One-click atomic candidate selection, Suggest questions & multi-candidate consumers (Area E)
convex/domain/framingCore.ts, convex/domain/framingEditAuthority.ts
                                                + guard eventChoice clearing on cited message revision >= eventChoice revision; reject unresolved_event in framing_analyst_conflict while eventChoice active; load alternativesRevisionId at :506-518 for clarifiedRevisionId; normalize/strip candidateIds from baseline in prepareFramingSave before contentHash
convex/framing.ts, convex/execution/conversations.ts
                                                + extend chooseEvent with requestKey, delivery ("queue" | "steer"), optional turnId: check choice:${requestKey} before expectedRevision (verify matching candidateId/baseRevisionId on retry; reject conflicting key reuse), retain current.content.questions while resolving candidate membership and restoration from original (alternativesRevisionId ?? current) stripping candidateIds, then invoke shared full framed-conversation submission helper (stopping blocked active turn, clearing queuePaused when permitted, recording "I meant the {label}.", and scheduling pumpWorkbench) in the same transaction
src/components/workspace/start/connected-start-workspace.tsx, start-screens.tsx, program-slots.ts
                                                + wire one-click chooseEvent (passing requestKey + queue/steer + activeTurnId); add quiet "Suggest questions" button beside "Add question" in program footer (start-screens.tsx:1207-1236) calling conversations.submit when unlaunched, idle, and logicalCount < questionLimit; consume framingCondition.ts ("Only for A or B"); deduplicate multi-candidate questions in programSlots/programLabels

# P5 — Automated Pi reviewer resilience and pin-compatible navigation (Area D)
convex/schema.ts, convex/qualificationCampaigns.ts
                                                + add status: "failed_reserved" on qualificationAnalysisAttempts; recordAnalysisFailure (rejects "settled", idempotent on matching diagnostic, keeps reservationMicros charged); settleAnalysis preserves identical "settled" replay (lost-ack recovery), rejects conflicting settlements, and rejects "failed_reserved" before any refund/write
scripts/evaluations/workbench-browser/campaign-review.ts
                                                + classifyProviderReviewError() (full HTTP + OpenAI Responses API taxonomy, excluding local post-response persistence errors); buffer stream events in streamFunction until completion/error (investigation + compaction); bounded consecutive transient retries (max 2, backoff 1s/3s or Retry-After) under fresh attemptKey; gate scenarioDigests in context on !retained || Object.hasOwn(retained.context, "scenarioDigests")
scripts/evaluations/workbench-browser/journal.ts
                                                + record analysis_failed entry with disposition (transient | terminal) and logical retry count; replay skips transient failures only when followed by retained success or remaining retry budget, stops without new dispatch if ending on terminal failure or exhausted retries, and keeps unknown (crash) blocked
scripts/evaluations/workbench-browser/campaign-assessment.ts, convex/execution/fixtureQualificationInspection.ts
                                                + export hash-verified published reply text for new lots; emit pin-compatible scenarioDigests (marking reply excerpt unavailable on older archives lacking body text)
```

### Verification Seams

- **P1:** `convex-test` refusal tests in `operation-conformance.test.ts`, `operation-result-contracts.test.ts`, `workbench-native-interface.test.ts`, and `sources-mission.test.ts` verifying multi-issue `issues[]` preservation (bounded by `MAX_VALIDATION_FEEDBACK_ISSUES`), legacy `validation` read fallback, `examineContributions` invalid documentary-control output preserving its `documentaryControl` issue through `sourcesMissionActions`, and zero new singular writes across `piInvocation.ts`, `operations.ts`, and `examineContributions.ts`.
- **P2:** `pnpm agent-skills:check`, `pnpm lint` (`check-execution-boundaries.ts` Tier 1 clean), unit parity test between `zodToConvex(v20Schema)` and the Tier 1 Convex validator, all four `initial`/`established` × `single`/`multi`-message schema combinations verified through Pi's serializer (rejecting bare `{ kind: "unresolved_event" }` on initial writes and accepting carry-forward on established writes), v20 `unresolved_event` + multi-candidate `candidateIds` native adoption/receipt/Sources handoff tests, and a v19 replay test pinned to its retained `piInputProfiles.json` key.
- **P3:** `convex-test` tests in `framing-advisories.test.ts` and `workbench-framing-attribution.test.ts` covering post-save `read_public_context`, `acquire_document`, and `read_in_context` ordered by `sequence`, fingerprint stripping from both the immediate model prompt and `invocation_refused` history observation, `candidates: []` non-vacuous behavior, v19/read-only/post-Start non-triggering, one-shot refusal + second submission pass + new-fingerprint refusal, and `readResponseFacts` staying under 32 KiB.
- **P4:** `convex-test` tests for atomic `framing.chooseEvent` (initial pick, `Change` switching with `["c1", "c2"]`, identical double-click/retry returning existing revision without duplicate message/revision/turn, conflicting-key reuse rejected, blocked active turn stopped + `queuePaused` cleared + new choice admitted once, `queue` vs `steer`, filtered revision surviving failed turn), `framing.save` stripping caller-supplied/orphaned `candidateIds` before hashing, older queued/steered message blocked from clearing a newer `eventChoice`, follow-up `analyst` save clearing `eventChoice` and linking `clarifiedRevisionId` via `alternativesRevisionId`, and Start UI tests for `Suggest questions` visibility/guards/submission + `programSlots` / `programLabels` deduplication.
- **P5:** `qualification-review.test.ts` and `qualification-campaign-reviewer.test.mjs` verifying `settleAnalysis` preserves identical `"settled"` replay (lost-acknowledgement recovery) while rejecting conflicting settlements and `"failed_reserved"` (zero refund), `recordAnalysisFailure` is idempotent and rejects `"settled"`, `"reserved"` still throws `"Prior analysis dispatch outcome unknown"`, buffered mid-stream transient retries preserve Pi session and compaction state across fresh `attemptKey`s, local persistence errors do not retry, journal restart stops without dispatch after a terminal failure or exhausted 2-retry sequence while skipping transient failures followed by a retained success, terminal errors (`401`, `429 insufficient_quota`, `400`) stop immediately, and `scenarioDigests` preserves existing pin `assert.deepEqual` while handling archives with and without published body text.

## Patterns to Follow

- **Plain Convex module boundary:** Never export a `const` whose value or declared type references `internal.*` from a plain Convex module (`scripts/check-execution-boundaries.ts` enforced via `pnpm lint`).
- **Zod 4 single schema source:** Use `convex-helpers/server/zod4` (`zodToConvex`, `zid`) so runtime Convex validation and Pi draft-7 JSON Schema share one definition.
- **Append-only version pinning:** Never mutate historical `workbench_v1` definitions (v1–v19) or published `research-methods-v1..v10` entries in `agentSkillPackages.json`; regenerate packages via `pnpm agent-skills:sync` and verify with `pnpm agent-skills:check`.
- **Fail-closed accounting:** Every paid/metered analysis attempt keeps its `reservationMicros` charged on failure; only an explicit diagnostic transitions `"reserved"` → `"failed_reserved"`.
- **Test cadence:** Follow `RED → GREEN` at the owning `convex-test` / script boundary before expanding to `pnpm lint`, `pnpm convex:check`, and `pnpm test`.

## Scope

- **In scope:** All five settled System Design areas (A, B, C, D, and E including one-click atomic `framing.chooseEvent` and the `Suggest questions` footer button) plus focused unit, `convex-test`, UI, and reviewer-script regression suites covering every defect surfaced in `framing-dated-v19-20261204b`.
- **Out of scope:** Running new paid live qualification campaigns (requires separate explicit authorization), altering `DEFAULT_RESPONSE_CONTROL_POLICY.enabled` (`false`), migrating historical `"open"` database rows, or changing v1–v19 historical definitions/profiles.
