---
type: structure-outline
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "f175784228d403ca5ffe4c00e99ffb09b3284e7a"
---

# Implementation Outline: Workbench Model Contracts and OpenRouter Transport

Implementation reconciliation (2026-12-06): the user requested pruning to these four approved phases. The recursive history proof and extra qualification harness machinery are removed; the route-snapshot accounting limitation remains as accepted by the design. Checked items retain their original evidence; current verification, instability and limits are tracked in [the scope reconciliation](11-approved-scope-reconciliation.md).

Implement the approved technical design ([04-tdd-model-contracts-and-transport.md](04-tdd-model-contracts-and-transport.md)) in four independently verifiable vertical phases ordered by dependency isolation. Phase 1 lands Pi reasoning continuity and model-visible history filtering without touching bundled profiles, Phases 2 and 3 align OpenRouter verified route ceilings, sampling, `model_context_v2` profiles, and the qualification relay, and Phase 4 promotes `workbench_v1` `v21` with one frozen operation admission and phase-clean framing contracts.

## Desired End State

- Multi-turn Pi runs retain `thinking` blocks (`thinking`, `thinkingSignature`, `redacted`) on canonical `AssistantMessage` commits and recovery snapshots so `pi-ai` replays `reasoning_details` across intra-turn tool calls, while `observableReplyJson` (`part: "reply"`) and every model-facing `consult_mission_state` path exclude reasoning and `invocation_request_recorded` entries without altering admin audit readers.
- Unpinned OpenRouter Pi requests omit wire `max_completion_tokens` / `max_tokens` only when `/models/:slug/endpoints` verifies finite bounds across every active endpoint (`verifiedRouteMaxOutputTokens`), keeping worst-case accounting reservations across `providerCallReceipts`, `piModelProfiles` (`model_context_v2`), and `relay.mjs`, while omitting `temperature` whenever reasoning is active or `"temperature"` is unsupported and preserving AI SDK one-shot caps, compaction caps, pinned routes, and historical revisions.
- New Workbench conversations default to `workbench_v1` `v21` (with `v20` preserved in `supportedDefinitions()`), computing `workbenchOperationAdmission` once outside serialized `domain` bytes across every schema consumer, exposing phase-clean `domain.research` during unstarted idle framing, moving post-`Start` rules into `v21.method(run)`, and pinning rendered contracts with Vitest snapshots.

## Implementation Overview

- [x] Phase 1: Retain Pi `thinking` blocks for replay while excluding them from model-visible history
- [x] Phase 2: Separate wire output caps from verified route-wide reservations and make sampling reasoning-aware
- [x] Phase 3: Align qualification relay admission and worst-case budget reservation
- [x] Phase 4: Introduce `workbench_v1` `v21` with frozen operation admission and phase-clean framing contracts

## Phase 1: Retain Pi `thinking` blocks for replay while excluding them from model-visible history

This phase lands first because it touches neither bundled native input profiles nor Workbench definition versions, so its replay, recovery, compaction, and history-visibility guarantees can be verified immediately in isolation.

### Change Outline

```text
convex/
├── integrations/
│   └── piMission.ts        # retain thinking blocks on canonical AssistantMessage; derive observableReplyJson
└── execution/
    └── history.ts          # hide/refuse invocation_request_recorded across all model-facing consult_mission_state paths
context/
└── TECH.md                 # update line 228 traceability rule for internal Pi thinking replay
```

Keep one canonical reconstructed `AssistantMessage` in `convex/integrations/piMission.ts` (`lines 1493–1583`) for `piCommits` and `backendOutputJson`, and derive `observableReplyJson` (`part: "reply"`) from that message without `thinking` blocks while preserving the `rawArguments !== null` completeness guard:

```ts
// convex/integrations/piMission.ts
// 1. Canonical AssistantMessage (piCommits + backendOutputJson):
if (c.type === "thinking") {
    return [{
        type: "thinking",
        thinking: c.thinking,
        ...(c.thinkingSignature ? { thinkingSignature: c.thinkingSignature } : {}),
        ...(c.redacted !== undefined ? { redacted: c.redacted } : {}),
    }];
}

// 2. Derived observable journal projection (part: "reply"):
function projectObservableAssistantReply(
    message: AssistantMessage,
    toolArguments: Map<string, CapturedToolArguments>,
) {
    return {
        ...message,
        content: message.content.flatMap((c) => {
            if (c.type === "thinking") return [];
            if (c.type === "toolCall") return [{ ...c, ...toolArguments.get(c.id) }];
            return [c];
        }),
    };
}
```

Enforce the `event.kind !== "invocation_request_recorded"` model-visibility boundary across all four `consult_mission_state` paths in `convex/execution/history.ts`, leaving `readHistoryEvent` and `readMissionHistoryEventFragment` verbatim for authorized admin/qualification audit:

```diff
 convex/execution/history.ts
   pinHistoryRead (lines 116–174)
+    for retained pins (lines 116–120), load ctx.db.get(retained.reference) and refuse event.kind === "invocation_request_recorded"
+    refuse resolved.reference when event.kind === "invocation_request_recorded" (lines 163–174)
   readHistoryPage cursor & reference lookup (lines 781–797)
+    refuse referenced.kind === "invocation_request_recorded" on cursor continuation
   page reader loop (lines 821–885, keeping sourcesRead++ before the check)
+    if (event.kind === "invocation_request_recorded") {
+        next = !reference && event.sequence < frontier.sequence
+            ? { source: "mission", sequence: event.sequence + 1, offset: 0 }
+            : null;
+        if (sourcesRead >= HISTORY_PAGE_SIZE) break;
+        offset = 0;
+        continue;
+    }
```

Update `context/TECH.md:228` to permit retaining provider `thinking` / `reasoning_details` blocks inside internal Pi assistant history and recovery snapshots for multi-turn tool-use replay while keeping analyst surfaces and observable mission history reasoning-free.

Tests to update and add (write failing tests first):
- `src/__tests__/convex/execution/pi-native-transport-request-receipt.test.ts`: reverse line `656` to assert same-model `reasoning_details` replay across intra-turn tool calls while `observableReplyJson` omits `thinking`; add cases for signature-only blocks, crash recovery/reopen from `backendOutputJson`, compaction omitting `thinking` from summary input, and `PI_SESSION_MAX_BYTES` (`32 MiB`) exhaustion accounting.
- `src/__tests__/convex/execution/journal.test.ts`: verify a unique reasoning marker in a retained `invocation_request_recorded` event (including backfilled `historySourceSequence` between visible events, a hidden event sitting at `frontier.sequence`, a run of `> HISTORY_PAGE_SIZE` hidden events, and a pre-existing targeted continuation) is excluded/refused by `consult_mission_state` across pin, retained pin, cursor, and pagination without stalling `next` or throwing `mission_history_unavailable`, while remaining intact through the authorized audit reader (`readHistoryEvent` / `readMissionHistoryEventFragment`).

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/pi-native-transport-request-receipt.test.ts src/__tests__/convex/execution/journal.test.ts` — proves thinking replay, recovery, compaction, storage bounds, and request-event visibility enforcement.
- [x] `pnpm docs:check` — verifies `context/TECH.md` links, structure, and policy checks.
- [x] `pnpm convex:check` — typechecks the Convex backend.
- [x] `node --experimental-strip-types scripts/check-execution-boundaries.ts` — verifies import tier boundaries remain intact.

#### Manual Verification

- [x] Review the revised sentence at `context/TECH.md:228` to confirm it reflects the agreed separation between internal Pi replay, reasoning-free observable history, and admin-only audit retention without introducing session/run logs.

## Phase 2: Separate wire output caps from verified route-wide reservations and make sampling reasoning-aware

This phase separates OpenRouter's wire `max_completion_tokens` filter from `known_final_v1` worst-case accounting, makes `temperature` reasoning-aware across Pi and AI SDK callers, and rolls out `model_context_v2` profiles while preserving `workbench_v1` `v20` so transport changes are isolated from prompt/contract changes.

### Change Outline

```text
convex/
├── modelConfigurationSchema.ts           # add optional verifiedRouteMaxOutputTokens on modelDescriptor
├── modelConfiguration.ts                 # validate optional verifiedRouteMaxOutputTokens at finishPreparation (lines 581–593)
├── modelConfigurationActions.ts          # fetch /models/:slug/endpoints on unpinned routes to compute verifiedRouteMaxOutputTokens
├── fixtures/
│   └── browserModelMetadata.ts           # serve deterministic /models/:slug/endpoints fixture for offline browser E2E
├── integrations/
│   ├── modelRouting.ts                   # build request before generation.temperature; omit temperature when reasoningActive or unsupported
│   ├── modelInput.ts                     # preparePiModelPayload uncapped vs capped/passthrough mode; piInputProfileKey model_context_v2
│   ├── piMission.ts                      # pass { explicitMaxTokens: options?.maxTokens } into preparePiModelPayload
│   ├── piInputProfiles.json              # regenerated via UPDATE_PI_INPUT_PROFILES=1
│   └── piInputProfileCatalog.json        # regenerated alongside piInputProfiles.json
└── execution/
    └── providerCallReceipts.ts           # validate output <= (verifiedRouteMaxOutputTokens ?? maxTokens)
```

Compute `verifiedRouteMaxOutputTokens` on new unpinned OpenRouter revisions without mutating `descriptor.maxTokens` (preserving AI SDK structured one-shots in `modelCapacity.ts:11` and keeping unverified historical revisions capped on refresh), and validate it at the `finishPreparation` mutation boundary (`convex/modelConfiguration.ts:581–593`: if present, require `current.provider === undefined && Number.isSafeInteger(d.verifiedRouteMaxOutputTokens) && d.verifiedRouteMaxOutputTokens >= 1`, else `throw executionError("model_not_compatible")`):

```text
modelConfigurationActions.prepareModel (unpinned route)
  fetch /models (top_provider.max_completion_tokens -> descriptor.maxTokens)
  fetch /models/:slug/endpoints (bounded metadata reader + failure settlement)
  active = endpoints where status === 0
  if active.length > 0 and every endpoint has finite positive int context_length (and max_completion_tokens if non-null):
    endpointBound = min(max_completion_tokens ?? context_length, context_length)
    verifiedRouteMaxOutputTokens = max(min(topProviderMax, modelContextWindow), ...active.map(endpointBound))
  else:
    verifiedRouteMaxOutputTokens = undefined
```

Build `request` before `generation` in `convex/integrations/modelRouting.ts` (`lines 143–183`) and split wire omission from reservation in `convex/integrations/modelInput.ts` (`lines 167–209, 406–410`):

```ts
// convex/integrations/modelRouting.ts
const reasoningActive = request.reasoning?.enabled === true;
const supportsTemperature =
    !descriptor?.supportedParameters ||
    descriptor.supportedParameters.includes("temperature");
const generation = {
    maxOutputTokens: descriptor?.maxTokens,
    temperature: !reasoningActive && supportsTemperature ? 0 : undefined,
    maxRetries: 0,
    timeout,
};

// convex/integrations/modelInput.ts — preparePiModelPayload(payload, route, options?: { explicitMaxTokens?: number })
const uncappedBound = route.descriptor?.verifiedRouteMaxOutputTokens;
const uncappedAllowed =
    route.provider === undefined &&
    options?.explicitMaxTokens === undefined &&
    uncappedBound !== undefined;
// 1. uncappedAllowed:
//      delete prepared.max_tokens & prepared.max_completion_tokens;
//      effectiveMaxOutputTokens = uncappedBound
// 2. route.descriptor === undefined (WORKBENCH_MODEL_ROUTE / nativePiFixtureRoute):
//      preserve incoming payload max_tokens / max_completion_tokens passthrough;
//      effectiveMaxOutputTokens = prepared.max_completion_tokens ?? prepared.max_tokens
// 3. route.descriptor !== undefined (compaction explicitMaxTokens, pinned route, or unverified historical revision):
//      nativeCap = native.max_completion_tokens ?? native.max_tokens
//      descriptorCap = Math.min(route.descriptor.maxTokens, route.descriptor.contextWindow)
//      clampedCap = Math.min(options?.explicitMaxTokens ?? descriptorCap, nativeCap ?? descriptorCap, descriptorCap)
//      field = route.descriptor.supportedParameters !== undefined
//          ? (route.descriptor.supportedParameters.includes("max_completion_tokens") ? "max_completion_tokens" : "max_tokens")
//          : (native.max_tokens !== undefined && native.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens")
//      set prepared[field] = clampedCap and delete the other key;
//      effectiveMaxOutputTokens = clampedCap
// Always `delete prepared.temperature` when generation.temperature === undefined (incoming payload may carry temperature).

// convex/integrations/modelInput.ts — piInputProfileKey
settings: args.nativeRoute ? modelCallSettings(args.nativeRoute).request : null,
temperature: args.nativeRoute
    ? (modelCallSettings(args.nativeRoute).generation.temperature ?? null)
    : null,
verifiedRouteMaxOutputTokens:
    args.nativeRoute?.descriptor?.verifiedRouteMaxOutputTokens ?? null,
nativeOutputPolicy: "model_context_v2",
```

Update `convex/execution/providerCallReceipts.ts:416` to validate `output <= (model.descriptor.verifiedRouteMaxOutputTokens ?? model.descriptor.maxTokens)` and extend `convex/fixtures/browserModelMetadata.ts` to serve deterministic `/models/:slug/endpoints` payloads.

Regenerate bundled native input profiles with `UPDATE_PI_INPUT_PROFILES=1 pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1` and verify rollout readiness against configured and retained historical revisions via the paginated refresh path (`modelConfigurationActions.ts:361`).

Tests to update and add (write failing tests first):
- `src/__tests__/convex/admin/model-configuration.test.ts`: update the existing unpinned `prepare` test (`lines 145–211`, which currently throws on URLs other than `/api/v1/models` and asserts `toHaveBeenCalledTimes(1)`) to serve `/models/:slug/endpoints` and assert 2 fetches + `verifiedRouteMaxOutputTokens`; add cases for differing active endpoint ceilings (`top_provider` vs higher/lower active endpoints), inactive endpoint exclusion, null/missing `context_length` leaving `verifiedRouteMaxOutputTokens` undefined, fetch failure settlement, `finishPreparation` rejecting invalid or pinned `verifiedRouteMaxOutputTokens`, historical `refreshRevision()` keeping `verifiedRouteMaxOutputTokens: undefined`, and AI SDK one-shots continuing to use `descriptor.maxTokens`.
- `src/__tests__/convex/integrations/source-qualification-transport.test.ts`, `src/__tests__/convex/integrations/model-routing.test.ts`, & `src/__tests__/convex/integrations/model-effort-transport.test.ts`: update `source-qualification-transport.test.ts:157` (where reasoning-active AI SDK one-shot previously asserted `temperature: 0`) to assert omitted `temperature`, and verify `delete prepared.temperature` removes incoming payload `temperature` when reasoning is active (`model-effort-transport.test.ts:66`).
- `src/__tests__/convex/execution/pi-input-capacity.test.ts` & `src/__tests__/convex/integrations/model-route-version.test.ts`: `preparePiModelPayload` uncapped omission vs `descriptor === undefined` passthrough vs compaction `explicitMaxTokens` vs pinned `max_tokens` spelling vs `supportedParameters === undefined` spelling preservation; reasoning-active vs non-reasoning temperature omission; `model_context_v2` profile key lookup for a pre-configured route and an older pinned conversation after paginated refresh.
- `src/__tests__/convex/execution/pi-native-transport-compaction-capacity.test.ts` & `src/__tests__/convex/execution/native-delivery-replay.test.ts`: assert unpinned open-ended turns omit wire cap while preserving `effectiveMaxOutputTokens = verifiedRouteMaxOutputTokens` in receipts, whereas compaction turns still send their explicit clamped cap (`effectiveMaxOutputTokens: 1` at line `316` preserved).

Note: Automated Vitest and Node protocol suites stay green independently after Phase 2, while running live or dry browser qualification through `relay.mjs` requires Phase 3 to land alongside Phase 2.

### Validation

#### Automated Verification

- [x] `UPDATE_PI_INPUT_PROFILES=1 TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1` — regenerates `piInputProfiles.json` / `piInputProfileCatalog.json` for `model_context_v2` and verifies offline capacity measurements.
- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/admin/model-configuration.test.ts src/__tests__/convex/integrations/source-qualification-transport.test.ts src/__tests__/convex/integrations/model-routing.test.ts src/__tests__/convex/integrations/model-effort-transport.test.ts src/__tests__/convex/execution/pi-input-capacity.test.ts src/__tests__/convex/integrations/model-route-version.test.ts src/__tests__/convex/execution/pi-native-transport-compaction-capacity.test.ts src/__tests__/convex/execution/native-delivery-replay.test.ts` — verifies `/endpoints` verification, wire omission, compaction caps, sampling, receipts, and profile lookup.
- [x] `pnpm resource-policy:check` — confirms zero literal token caps outside `convex/resourcePolicy.ts`.
- [x] `pnpm convex:check` — typechecks the Convex backend.

#### Manual Verification

- [x] Confirmed git diff on `piInputProfiles.json` retains existing `model_context_v1` entries under `retainedProfiles`.

## Phase 3: Align qualification relay admission and worst-case budget reservation

This phase updates the browser-qualification relay immediately after the transport contract changes so local and paid qualification runs enforce the exact same sampling, wire-cap, and worst-case reservation rules before Phase 4 introduces `v21`.

### Change Outline

```text
scripts/evaluations/workbench-browser/
└── relay.mjs                         # extract validateAndReserveRelayRequest; nested route.descriptor; policy-maxima reserve
src/__tests__/config/
└── workbench-relay.test.mjs          # unit tests on helper + live injected-upstream accepted & underfunded refusal tests
```

Validate optional `verifiedRouteMaxOutputTokens` when loading `relay-route.json` (`lines 385–399`: if present, require `prepared.provider === undefined && Number.isSafeInteger(verifiedRouteMaxOutputTokens) && verifiedRouteMaxOutputTokens >= 1`), and extract a pure `validateAndReserveRelayRequest(payload, route, limits)` helper in `scripts/evaluations/workbench-browser/relay.mjs` (`lines 430–502`) that preserves the `control.mode === "dry"` early return (`lines 458–469`) between request-contract validation and live budget enforcement:

```text
validateAndReserveRelayRequest(payload, route, limits?)
  descriptor = route.descriptor
  reasoningActive =
      descriptor?.reasoning !== false &&
      route.reasoningEffort !== "none" &&
      (route.reasoningEffort != null || descriptor?.reasoning === true)
  supportsTemperature = !descriptor?.supportedParameters || descriptor.supportedParameters.includes("temperature")
  expectedTemperature = !reasoningActive && supportsTemperature ? 0 : undefined
  reject if payload.model !== route.model || payload.temperature !== expectedTemperature
  reject if payload.reasoning?.effort !== route.reasoningEffort
  reject if provider.only / provider.require_parameters / provider.max_price violate route or policy ceilings
  reject if both payload.max_tokens and payload.max_completion_tokens are present
  wireCap = payload.max_completion_tokens ?? payload.max_tokens
  if wireCap === undefined:
    require route.provider === undefined && Number.isSafeInteger(descriptor?.verifiedRouteMaxOutputTokens) && descriptor.verifiedRouteMaxOutputTokens >= 1
    reservedOutputTokens = descriptor.verifiedRouteMaxOutputTokens
  else:
    require Number.isSafeInteger(wireCap) && 1 <= wireCap <= Math.min(descriptor.maxTokens, descriptor.contextWindow)
    reservedOutputTokens = wireCap
  reserveUsd = (descriptor.contextWindow * MODEL_MAX_INPUT_PRICE_PER_MILLION + reservedOutputTokens * MODEL_MAX_OUTPUT_PRICE_PER_MILLION) / 1e6
  if limits !== undefined: // live mode only (after dry early return and fingerprint verification)
    reject if (limits.maximumRequests !== undefined && limits.calls >= limits.maximumRequests)
           || limits.budgetedUsd + reserveUsd > limits.maximumCostUsd
  return { reservedOutputTokens, reserveUsd }
```

Tests to update and add (write failing tests first):
- `src/__tests__/config/workbench-relay.test.mjs`: update existing fixture payloads where `reasoning.enabled: true` previously passed `temperature: 0`; add unit assertions on `validateAndReserveRelayRequest` covering reasoning-active temperature omission, non-reasoning unsupported-temperature omission, dual `max_tokens` + `max_completion_tokens` rejection, uncapped omission allowed only when `verifiedRouteMaxOutputTokens` is present on an unpinned route, and live injected-upstream tests proving an accepted uncapped request forwards without `max_completion_tokens` while an underfunded request is refused before the upstream fetch is called.

### Validation

#### Automated Verification

- [x] `node --experimental-strip-types --test src/__tests__/config/workbench-relay.test.mjs` — verifies relay sampling validation, wire-cap admission, and live injected-upstream budget refusal.
- [x] `pnpm test:protocol` — runs the full Node protocol/config suite.

#### Manual Verification

- None.

## Phase 4: Introduce `workbench_v1` `v21` with frozen operation admission and phase-clean framing contracts

This phase lands last so `v21` inherits the Phase 1–3 replay, sampling, and transport behavior, updates the default Workbench binding once, and refreshes `piInputProfiles.json` / `piInputProfileCatalog.json` cleanly for the final `v21` tool schemas and instructions.

### Change Outline

```text
convex/
├── domain/
│   ├── workbenchContracts.ts         # WORKBENCH_PHASE_CLEAN_MODEL_CONTRACT_VERSION = 21 + supportsPhaseCleanWorkbenchResearch()
│   ├── workbenchContext.ts           # preserve preparedWording (5th); add options.phaseCleanModelResearch (6th) + typed admissionFacts
│   └── workbenchAgent.ts             # workbenchV21Definition (post-Start clause split into method(run), v21 context, simulate alignment)
├── execution/
│   ├── agentDefinition.ts            # optional typed admissionFacts on context() ready return
│   ├── agentCatalog.ts               # register workbenchV21Definition as default + explicitly add workbenchV20Definition to supportedDefinitions()
│   ├── agentAuthorityCatalog.ts      # register v21 authority
│   ├── context.ts                    # compute frozen workbenchOperationAdmission once; return in build validator & handler
│   ├── conversations.ts              # thread workbenchOperationAdmission into requireConversationCapacity (startTurn / appendQueuedToTurn)
│   ├── invocationLifecycle.ts        # pass frozen admission to agentToolSchemas (lines 592, 629) and persist (line 660)
│   ├── invokeAgentModel.ts           # pass invocation.workbenchOperationAdmission to agentToolSchemas (line 180)
├── integrations/
│   ├── piMission.ts                  # refreshTools (line 784): pass frozen admission to buildTools & agentToolSchemas
│   ├── piInputProfiles.json          # refreshed via UPDATE_PI_INPUT_PROFILES=1 to add v21 entries
│   └── piInputProfileCatalog.json    # refreshed alongside piInputProfiles.json
└── responseControlCore.ts            # pass { phaseCleanModelResearch: supportsPhaseCleanWorkbenchResearch(mission.definitionVersion) } alongside preparedWording
```

Thread one frozen `workbenchOperationAdmission` (reusing `projectWorkbenchOperationAdmission`'s `"toolAvailability" in domain` fast path and `workbenchOperationAdmission` validator in `convex/domain/workbenchContracts.ts:47`) from `buildMissionContext` through every schema consumer so `modernSources` never enters `v21`'s serialized `domain` JSON:

```diff
 buildMissionContext (convex/execution/context.ts)
   definition.context(ctx, mission, run, options)
     readWorkbenchFacts(ctx, run, mission, instructionTexts, preparedWording, { phaseCleanModelResearch: version >= 21 })
+      context: v21 omits modernSources; unstarted idle framing exposes { phase, status, executionGeneration, started, actions: { start }, summary }
+      admissionFacts?: { modernSources: boolean; research: { controlAvailable: boolean } }
+  workbenchAdmission = definition.id === "workbench_v1"
+      ? projectWorkbenchOperationAdmission(
+            domainContext.admissionFacts
+                ? {
+                      ...assembled,
+                      domain: {
+                          ...assembled.domain,
+                          modernSources: domainContext.admissionFacts.modernSources,
+                          research: {
+                              ...assembled.domain.research,
+                              ...domainContext.admissionFacts.research,
+                          },
+                      },
+                  }
+                : assembled,
+            definition.version,
+        )
+      : undefined
-  operations = agentToolSchemas(definition, assembled)
+  operations = agentToolSchemas(definition, workbenchAdmission ?? assembled)
   return { kind: "ready", inputJson, nativeMessageIds, workbenchOperationAdmission? }
     ├─ conversations.ts (startTurn / appendQueuedToTurn -> requireConversationCapacity)
     ├─ invocationLifecycle.ts (lines 592, 629, 660)
     ├─ invokeAgentModel.ts (line 180)
     ├─ piMission.ts (refreshTools line 784: buildTools + agentToolSchemas)
     └─ src/__tests__/setup/workbench.ts (workbenchAdmissionInput line 136)
```

Split strictly post-launch clauses (`After launch...`, `Use consult_prepared_material...`, `A refused control...`) out of `workbenchV21Definition.instructions` into the `if (run.fixedFramingRevisionId)` branch of `workbenchV21Definition.method(run)`, keeping cross-phase guidance (`research.summary`, documentary support, `search_available_material`, `read_in_context`) in `v21.instructions`. Update `workbenchAgent.ts:1009` (`simulate`) from `agentToolSchemas(workbenchDefinition, input)` to `agentToolSchemas(this, input)` and leave `convex/execution/simulation.ts` untouched (simulation only emits `adjust_framing` during unstarted framing). Keep `v4`–`v20`, `readResearchState()`, `researchStateValidator`, `consult_run_state` v3, and UI queries untouched.

Tests to update and add (write failing tests first):

| Test file | Coverage and updates |
| --- | --- |
| `src/__tests__/convex/execution/workbench-v21-rendered-contract.test.ts` (new) | Vitest snapshots of `v21` `instructions`, `method(run)`, and `domain` JSON in unstarted idle `framing` vs post-`Start`; assert absent negative fields in framing, preserved `research.summary` and documentary-support clauses, modern post-Start `transmit_source_request` without `domain.modernSources`, and empty-tool correction serialization. |
| `src/__tests__/convex/execution/workbench-summary-wording.test.ts` | Terminal/failed framing keeps full `domain.research`; unstarted idle framing uses phase-clean projection; `readResponseFacts()` and `factsRevisionHash` share the exact `v21` projection and preserve `preparedWording`. |
| `src/__tests__/convex/execution/pi-input-capacity.test.ts` | Exercise `v21` `nativeToolSets` exhaustiveness with frozen `workbenchOperationAdmission` and refresh bundled `piInputProfiles.json` / `piInputProfileCatalog.json`. |
| `src/__tests__/setup/workbench.ts:136`, `src/__tests__/convex/execution/workbench-documentary-continuity.test.ts:2030` | Pass `context.workbenchOperationAdmission ?? JSON.parse(context.inputJson)` into `agentToolSchemas`. |
| `src/__tests__/convex/execution/agent-definition-selection.test.ts:30, 53`, `operation-conformance.test.ts:372`, `agent-skills.test.ts:66, 103, 487, 570, 638` (`version >= 20`), `src/__tests__/convex/sources/sources-mission.test.ts:15`, `src/__tests__/convex/sources/generation-resilience-transition.test.ts:26`, `separated-agent-context.test.ts:477`, `qualification-method-comparison.test.ts:115` | Update default `workbench_v1` version assertions from `20` to `21` while keeping explicit pinned `v20` resolution covered. |

### Validation

#### Automated Verification

- [x] `UPDATE_PI_INPUT_PROFILES=1 TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts --maxWorkers=1` — adds `v21` bundled profiles while retaining `v20` profiles.
- [x] `TMPDIR=/tmp TEMP=/tmp TMP=/tmp pnpm exec vitest run src/__tests__/convex/execution/workbench-v21-rendered-contract.test.ts src/__tests__/convex/execution/workbench-summary-wording.test.ts src/__tests__/convex/execution/workbench-authority.test.ts src/__tests__/convex/execution/workbench-approvals.test.ts src/__tests__/convex/execution/agent-definition-selection.test.ts src/__tests__/convex/execution/operation-conformance.test.ts src/__tests__/convex/execution/agent-skills.test.ts src/__tests__/convex/execution/separated-agent-context.test.ts src/__tests__/convex/execution/qualification-method-comparison.test.ts src/__tests__/convex/execution/workbench-documentary-continuity.test.ts src/__tests__/convex/sources/sources-mission.test.ts src/__tests__/convex/sources/generation-resilience-transition.test.ts` — verifies `v21` contracts, snapshots, admission plumbing, and retained `v20` compatibility.
- [x] `pnpm format && pnpm typecheck && pnpm lint && pnpm docs:check && pnpm test` — runs final repository-wide validation after all four phases are complete (justified by transversal execution/transport/default-definition changes).

#### Manual Verification

- [x] Inspect the generated Vitest snapshots for `v21` `framing` and post-`Start` prompts to confirm framing turns contain zero post-launch negative state (`modernSources`, `controlAvailable: false`, `nextCapability: null`, `research_control_not_supported`) or post-launch-only instructions, while post-`Start` turns preserve all documentary and control guidance.

## Completion

The original implementation record is [superseded](06-implementation-and-verification.md). Independent review withdrew acceptance, and the stale endpoint-bound assurance remains under investigation within the reaffirmed plan. Current corrected behavior, executed checks and unresolved limits are recorded in [the correction record](08-corrections-and-review-iterations.md).

## Open Questions

None.
