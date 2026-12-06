---
type: design-tdd
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "f175784228d403ca5ffe4c00e99ffb09b3284e7a"
---

# Technical Design: Workbench Model Contracts and OpenRouter Transport

Implementation reconciliation (2026-12-06): the user requested pruning back to the four approved phases. Verified unpinned native routes omit wire output caps even when the SDK automatically reduces its default; explicit caller caps remain clamped. The retroactive history-proof/replay layer and additional relay lifecycle/privacy machinery are removed. Route-snapshot drift remains the design's known qualification limit, not a new implementation blocker. Current evidence is recorded in [the scope reconciliation](11-approved-scope-reconciliation.md).

## System Design

### 1. Workbench v21 separates internal operation admission from phase-clean model contracts

Today, `readWorkbenchFacts()` (`convex/domain/workbenchContext.ts`) feeds one `context` object containing `modernSources` and the full `readResearchState()` output into both internal tool admission (`projectWorkbenchOperationAdmission`) and the serialized `domain` JSON sent to the model. During `framing`, `supportsResearchControl(run)` is `false`, so the model receives `modernSources: false`, `controlAvailable: false`, `pauseReason: null`, `pauseRequested: false`, `sources: null`, `nextCapability: null`, and four `applicable: false` post-launch actions alongside `actions.start.applicable: true`. Meanwhile, `v20.instructions` still carries post-launch rules (`consult_prepared_material`, control refusals, post-launch work explanation) on every `framing` turn.

Because `context.ts`, `piMission.ts`, and `invocationLifecycle.ts` currently re-parse `inputJson` to recompute offered tool schemas, simply deleting `modernSources` from `domain` would mis-select the legacy source-request schema on fixed framing or fail with `native_input_changed`.

```mermaid
flowchart LR
    RUN["run + readResearchState()"] -->|"internal facts (modernSources, controlAvailable)"| ADM["Frozen workbenchOperationAdmission (outside domain bytes)"]
    ADM --> TOOLS["agentToolSchemas / capacity / piMission refresh / dispatch check / normalization / adoption"]
    RUN -->|"v21 phase-clean domain.research"| DOM["domain JSON"]
    DOM --> MP["Model prompt (v21)"]
    DOM --> COH["readResponseFacts() -> check_response_coherence"]
    DOM --> HASH["factsRevisionHash"]
    RUN -->|"unchanged full ResearchState"| UI["UI queries & consult_run_state v3 & v4-v20"]
```

Agreed design:

- **New default definition `workbench_v1` `v21`:** Register `v21` in both `agentCatalog.ts` and `agentAuthorityCatalog.ts`. Pinned historical conversations (`v4`–`v20`), `readResearchState()`, `researchStateValidator`, `consult_run_state` v3, and frontend queries (`convex/workbench.ts`, `convex/sourcesWorkspace.ts`) remain unchanged.
- **Single frozen operation admission outside model-rendered bytes:** Project `workbenchOperationAdmission` (reusing its existing `toolAvailability` contract in `workbenchAgent.ts:1053`) once from internal facts before model rendering, and pass that frozen admission as the single input to schema selection (`agentToolSchemas`), input-capacity lookup, Pi refresh, dispatch comparison (`invocationLifecycle.ts`), normalization, and adoption. `modernSources` is never serialized into `v21`'s `domain` JSON.
- **Phase-clean `domain.research` shared by generation, advisory review, and revision hashing:** Keep `readWorkbenchFacts()` as the single owner of the versioned research projection. On `v21`, during unstarted idle framing (`!research.started && research.phase === "framing" && research.status === "idle"`), `domain.research` contains only `{ phase, status, executionGeneration, started, actions: { start }, summary }`. Once research has started (`research.started === true`) or in any non-idle/terminal state (`failed`, `cancelled`, `completed`, `paused`, `running`), `domain.research` contains the full `ResearchState` plus `summary`. Generation, `check_response_coherence` (`readResponseFacts`), and `factsRevisionHash` consume this exact same projection.
- **Phase-scoped instructions in `v21`:** Strictly post-`Start` rules (`consult_prepared_material`, refused control handling, and post-launch persisted-work explanation) move from `v21.instructions` into the post-`Start` branch of `v21.method(run)`. Rules needed in both phases (including `search_available_material` and `read_in_context`, which can run during `framing` after `acquire_document`) remain in `v21.instructions`.
- **Rendered-contract snapshots:** Vitest snapshots pin rendered `instructions`, `method(run)`, and `domain` JSON per phase (`framing` vs post-`Start`), plus modern post-Start source requests and empty-tool correction turns through the installed serializer, without introducing external prompt-management libraries.

### 2. Pi runtime history retains `thinking` blocks for replay, observable journal projects without them, and reasoning calls omit `temperature`

Today, `convex/integrations/piMission.ts:1493–1516` strips every `type === "thinking"` block when rebuilding `AssistantMessage.content`, following an earlier privacy/isolation rule in `context/TECH.md:228` (*"Rebuild Pi assistant history from visible text and tool calls"*). That same reconstructed `message` is serialized into both `backendOutputJson` (crash recovery) and `observableReplyJson` (`part: "reply"`, readable by `consult_mission_state` via `agentExecutionEvents`). Separately, `modelCallSettings()` (`convex/integrations/modelRouting.ts:146–150`) forces `temperature: 0` on every model advertising `"temperature"`, even when reasoning is active (`reasoning.enabled === true`), and `scripts/evaluations/workbench-browser/relay.mjs:432` hardcodes `p.temperature !== 0`.

```mermaid
flowchart LR
    SSE["OpenRouter SSE (reasoning_details)"] --> MSG["Reconstructed Pi AssistantMessage (single turn truth: text + toolCall + thinking)"]
    MSG -->|"piCommits & backendOutputJson"| PID["pi-durable loop & crash recovery"]
    PID -->|"same Pi identity (api, provider='openrouter', model)"| NEXT["Next OpenRouter request (reasoning_details replayed)"]
    PID -->|"different Pi model/api/provider"| DROP["pi-ai transformMessages drops thinking"]
    MSG -->|"derived projection: text + raw toolCall (no thinking)"| OBS["observableReplyJson (part='reply' -> consult_mission_state)"]
    SSE -->|"visiblePiProgress / progressObservation"| UI["Analyst UI (text only)"]
    SSE -->|"retainProviderReasoning & part='request'"| ADMIN["Admin / qualification audit only (never consult_mission_state)"]
```

Agreed design:

- **Single turn truth with explicit derived observable projection:** Keep `c.type === "thinking"` blocks (`thinking`, `thinkingSignature`, `redacted`) on the reconstructed Pi `AssistantMessage` (`piCommits` and `backendOutputJson`) so `pi-ai` replays `reasoning_details` across intra-turn tool calls and subsequent turns sharing the same Pi model identity `(api, provider: "openrouter", model)`. Derive `observableReplyJson` (`part: "reply"`) from that same `message` in one shared projection that keeps `text` and `toolCall` (with `rawArguments`) and excludes `thinking`, so `consult_mission_state` and paginated mission history never receive reasoning blocks as tool text.
- **Model-visible history boundary for `invocation_request_recorded`:** Because `consult_mission_state` accepts explicit `historyReference` lookups (`history.ts:122`), retained pins (`history.ts:116`), cursor continuations, and backfilled `historySourceSequence` pagination (`history.ts:798`, `journal.ts:1022`), enforce the `event.kind !== "invocation_request_recorded"` visibility rule across the entire model-facing read boundary in `history.ts` (new pin, retained pin, cursor continuation, and page reader skipping hidden entries while advancing the bounded scan). Exact verbatim `readHistoryEvent` / `readMissionHistoryEventFragment` reconstruction stays unchanged for authorized admin/qualification audit readers. Acceptance tests cover a backfilled request between visible events, a pre-existing targeted continuation, and a unique reasoning marker verified absent via `consult_mission_state` and present via authorized audit.
- **Replay lifetime and storage limits:** `pi-ai`'s `transformMessages` compares `(api, provider, model)` — because Workbench sets `provider: "openrouter"`, endpoint failover behind the same OpenRouter model slug still replays `thinking` blocks (upstream cross-endpoint acceptance remains a live-qualification boundary). Compaction (`compaction.js:331–335`) excludes `thinking` blocks from summaries, while prior durable commits continue counting toward the `32 MiB` session limit on reopen (`piStorage.ts:214`). Tests must cover signature-only blocks, crash recovery/reopen, compaction, fragmented history readers, and storage exhaustion.
- **Update `context/TECH.md:228`:** Revise the traceability contract to permit retaining provider `thinking` / `reasoning_details` blocks inside internal Pi assistant history and recovery snapshots for multi-turn tool-use replay, while preserving analyst-facing invisibility, reasoning-free observable mission history (`observableReplyJson` + `consult_mission_state` request refusal), and the separate administrator-only audit record.
- **Reasoning-aware `temperature` across Pi, AI SDK, and qualification relay:** In `modelCallSettings()` (`convex/integrations/modelRouting.ts`), set `temperature: 0` **only** when reasoning is inactive (`!request.reasoning?.enabled`) **and** `"temperature"` is supported (or `supportedParameters` is absent); otherwise omit `temperature` (`undefined`) so reasoning-active calls (both Pi and sibling AI SDK structured one-shots, which inherit `modelCallSettings().generation`) use the provider's native reasoning sampling default. `responseCoherence.ts` posts directly to OpenRouter Decisions without calling `modelCallSettings()` and stays unchanged. Update `relay.mjs:432` to enforce the exact same rule: require `temperature === 0` only when reasoning is inactive **and** `"temperature"` is supported by the route, and `undefined` otherwise.

### 3. Separate wire output limits from worst-case accounting reservations across OpenRouter transport, calibration, and relay

Today, `descriptor.maxTokens` (`top_provider.max_completion_tokens`: `943718` on `z-ai/glm-5.3-flash`, `384000` on `deepseek/deepseek-v4.1-flash-1017`) is conflated across three distinct roles: (1) OpenRouter's endpoint-capability wire filter (`max_completion_tokens` eliminates 16 of 36 active GLM endpoints, including first-party `z-ai/fp8` at `131072`, before workspace guardrails apply), (2) explicit caller-requested generation caps (such as `pi-durable` compaction passing `options.maxTokens = floor(0.8 * reserveTokens)`), and (3) worst-case financial budget reservation (`effectiveMaxOutputTokens` in `providerCallReceipts`, `qualificationCampaigns`, and `relay.mjs:492`). Additionally, on unpinned routes `modelConfigurationActions.ts:160, 235` only reads `top_provider.max_completion_tokens` without inspecting `/models/:slug/endpoints`, and `piInputProfileKey` (`modelInput.ts:403–410`) hashes `request` without `generation.temperature` under a static `nativeOutputPolicy: "model_context_v1"`.

```mermaid
flowchart LR
    CAT["OpenRouter /models + /endpoints"] --> DESC["descriptor.maxTokens (AI SDK / pinned) + verifiedRouteMaxOutputTokens? (all active endpoints bounded)"]
    DESC --> PREP["preparePiModelPayload(payload, route, options)"]
    PREP -->|"explicit cap (compaction), pinned route, or unverified historical revision"| WIRE_CAP["Wire payload WITH clamped cap (matching supportedParameters spelling)"]
    PREP -->|"unpinned + no explicit cap + verifiedRouteMaxOutputTokens present"| WIRE_OPEN["Wire payload WITHOUT max_completion_tokens / max_tokens (workspace guardrails + max_price + require_parameters)"]
    PREP -->|"effectiveMaxOutputTokens (wire cap if enforced, else verifiedRouteMaxOutputTokens)"| ACC["Dispatch & relay reservation -> providerCallReceipts, piModelProfiles, relay.mjs"]
```

Agreed design:

- **Explicit verified route-wide output bound (`modelDescriptor.verifiedRouteMaxOutputTokens`):** Keep `descriptor.maxTokens` unchanged (`top_provider.max_completion_tokens` on unpinned routes, endpoint ceiling on pinned routes) so structured AI SDK one-shots (`modelCapacity.ts:11`) and historical revisions keep their exact existing limits. When `modelConfigurationActions.ts` prepares a new unpinned OpenRouter revision, also fetch `/models/:slug/endpoints` (reusing the bounded metadata reader and failure settlement) and inspect every active endpoint (`status === 0`):
  - Each active endpoint's bound is `Math.min(max_completion_tokens ?? context_length, context_length)` only when `context_length` is a finite positive integer (and `max_completion_tokens`, if non-null, is a finite positive integer).
  - If **every** active endpoint yields a finite positive bound, set `descriptor.verifiedRouteMaxOutputTokens = Math.max(Math.min(topProviderMax, modelContextWindow), ...activeEndpointBounds)`.
  - If any active endpoint has an unknown/unusable bound (missing `context_length`, etc.) or no active endpoints exist, leave `verifiedRouteMaxOutputTokens` `undefined` (and historical revisions refreshed via `refreshRevision()` also keep `verifiedRouteMaxOutputTokens: undefined`).
- **Explicit output-limit mode at `preparePiModelPayload()`:** Uncapped wire omission (`unbounded_route`) activates **only** when `!route.provider && options?.explicitMaxTokens === undefined && route.descriptor?.verifiedRouteMaxOutputTokens !== undefined`.
  - On `unbounded_route`: omit both `max_completion_tokens` and `max_tokens` from the wire payload sent to OpenRouter while preserving `provider.require_parameters: true` and `provider.max_price`, and return `effectiveMaxOutputTokens = route.descriptor.verifiedRouteMaxOutputTokens`.
  - Otherwise (compaction `options.explicitMaxTokens`, pinned `route.provider`, or historical/unverified revision lacking `verifiedRouteMaxOutputTokens`): preserve the clamped wire cap (`<= Math.min(descriptor.maxTokens, descriptor.contextWindow)`), emitting `max_tokens` when `max_completion_tokens` is absent from `descriptor.supportedParameters` (catalogue validation in `modelConfigurationActions.ts:194` continues requiring `"max_tokens"`), and return `effectiveMaxOutputTokens = clampedWireCap`.
- **Consistent dispatch & relay accounting (`providerCallReceipts`, `relay.mjs`, `qualificationCampaigns`):** `providerCallReceipts.ts:416` validates `output <= (model.descriptor.verifiedRouteMaxOutputTokens ?? model.descriptor.maxTokens)`. `relay.mjs` reads nested `route.descriptor` (`contextWindow`, `maxTokens`, `verifiedRouteMaxOutputTokens`, `supportedParameters`, `reasoning`), rejects dual `max_tokens` + `max_completion_tokens`, enforces uncapped omission only when `verifiedRouteMaxOutputTokens !== undefined`, and computes `reserve` using policy price maxima (`MODEL_MAX_INPUT_PRICE_PER_MILLION` / `MODEL_MAX_OUTPUT_PRICE_PER_MILLION`, matching `qualificationUsage.ts:18`) with `reservedOutputTokens = wireCap ?? verifiedRouteMaxOutputTokens`. `qualificationCampaigns.ts:186, 248` explicitly retains its existing distinction between minimum preflight (1-token fallback when variants are uncalibrated or disagree) and exact dispatch receipt authority.
- **Sibling AI SDK structured one-shots:** Structured documentary calls (`modelTransport.ts:506, 968`, `modelCapacity.ts:11`) keep reading `Math.min(descriptor.maxTokens, descriptor.contextWindow)` unchanged because `descriptor.maxTokens` is never overwritten by `verifiedRouteMaxOutputTokens`.
- **Versioned native profile identity & rollout (`modelInput.ts:403–410, 450`):** Bump `nativeOutputPolicy` to `"model_context_v2"` and include `generation.temperature` and `verifiedRouteMaxOutputTokens ?? null` in `piInputProfileKey` so changed wire serialization avoids `model_profile_conflict` with retained immutable `"model_context_v1"` rows. Rollout regenerates bundled profiles (`piInputProfiles.json` / `piInputProfileCatalog.json`) and completes the existing paginated profile refresh (`modelConfigurationActions.ts:361`) for configured and retained revisions before admitting `v2` routes (historical revisions without `verifiedRouteMaxOutputTokens` calibrate with their enforced wire cap), verified against a pre-configured route and an older pinned conversation through the real capacity lookup.
- **Resource policy, offline fixtures & relay verification:** Zero synthetic token cutoffs or hardcoded output limits are introduced (`AGENTS.md` Resource Policy, `scripts/check-resource-policy.ts`). Extend `convex/fixtures/browserModelMetadata.ts` to serve deterministic `/models/:slug/endpoints` responses alongside `/models`. Exercise accepted and underfunded requests through `relay.mjs`'s existing injected-upstream test seam (and extracted pure admission helper), since `relay.mjs`'s `dry` branch returns before budget enforcement.

## Program Design

### 1. One frozen `workbenchOperationAdmission` flows outside `domain` bytes across every schema consumer

`projectWorkbenchOperationAdmission()` (`convex/domain/workbenchAgent.ts:1053–1059`) already short-circuits when given a pre-projected `WorkbenchOperationAdmission` (`if ("toolAvailability" in domain) return domain`). Reusing that existing contract (exported as `workbenchOperationAdmission` in `convex/domain/workbenchContracts.ts:47`) eliminates `modernSources` from `v21`'s serialized `domain` across every single `agentToolSchemas()` consumer without adding a second admission projector.

```diff
  buildMissionContext (convex/execution/context.ts)
    ├─ definition.context(ctx, mission, run, options)
    │    └─ readWorkbenchFacts(ctx, run, mission, instructionTexts, preparedWording, { phaseCleanModelResearch: version >= 21 })
+   │         ├─ context: domain JSON (v21: no modernSources; framing-only research when !started && framing && idle)
+   │         └─ admissionFacts?: { modernSources: boolean; research: { controlAvailable: boolean } }  // omitted on v4–v20
    ├─ assembled = { ..., domain: domainContext.context, conversationInstructions }
+   ├─ workbenchAdmission = projectWorkbenchOperationAdmission(admissionSnapshot, definition.version)
-   ├─ operations = agentToolSchemas(definition, assembled)
+   ├─ operations = agentToolSchemas(definition, workbenchAdmission ?? assembled)
    └─ return { kind: "ready", inputJson, nativeMessageIds, workbenchOperationAdmission? }
         ├─ conversations.ts (startTurn / appendQueuedToTurn -> requireConversationCapacity) ──▶ agentToolSchemas(definition, admission ?? input)
         ├─ invocationLifecycle.ts (lines 592, 629, 660) ──▶ agentToolSchemas(def, admission ?? snapshot) & persist on agentInvocations
         ├─ invokeAgentModel.ts (line 180)               ──▶ agentToolSchemas(definition, invocation.workbenchOperationAdmission ?? parsed)
         ├─ piMission.ts (refreshTools line 784)         ──▶ buildTools(admission ?? snapshot) & agentToolSchemas(def, admission ?? snapshot)
         ├─ piMission.ts (line 1753 -> piInvocation.ts)  ──▶ already prefers current.workbenchOperationAdmission
         └─ invocationResponseAdoption.ts (line 612)     ──▶ already prefers invocation.workbenchOperationAdmission
```

Key signatures and registration sites:

```ts
// convex/domain/workbenchContext.ts:36 — preserves 5th param `preparedWording`
export async function readWorkbenchFacts(
    ctx: QueryCtx,
    run: Doc<"researchRuns">,
    mission?: Doc<"agentMissions">,
    instructionTexts?: Map<Id<"agentMessageDeliveries">, string>,
    preparedWording?: AnalystTurnWording,
    options?: { phaseCleanModelResearch?: boolean },
); // ready return adds optional: admissionFacts?: { modernSources: boolean; research: { controlAvailable: boolean } }

// convex/execution/agentDefinition.ts:150 — AgentDefinition.context() ready return adds optional:
admissionFacts?: { modernSources: boolean; research: { controlAvailable: boolean } };

// convex/execution/context.ts:517 — internalQuery `build` return validator & handler projection add:
// (import `workbenchOperationAdmission` from "@convex/domain/workbenchContracts")
workbenchOperationAdmission: v.optional(workbenchOperationAdmission),
```

- **Catalog registration (`convex/execution/agentCatalog.ts:62, 180` & `convex/execution/agentAuthorityCatalog.ts:144`):** Register `workbenchV21Definition` (`version: 21`) as the default Workbench binding **and explicitly add `workbenchV20Definition` to `supportedDefinitions()`** so existing pinned `v20` conversations remain resolvable.
- **Instructions vs `method(run)` (`convex/domain/workbenchAgent.ts:105, 343, 349`):** Move only the strictly post-launch clauses (`After launch...`, `Use consult_prepared_material...`, `A refused control...`) out of the mixed instruction paragraphs into the `if (run.fixedFramingRevisionId)` branch of `workbenchV21Definition.method(run)`, preserving cross-phase guidance (`research.summary`, documentary support, `search_available_material` / `read_in_context`).
- **Simulation & advisory callers:** Update `workbenchAgent.ts:1005` (`simulate`) to respect the active version's admission/tool projection, and pass `{ phaseCleanModelResearch: supportsPhaseCleanWorkbenchResearch(mission.definitionVersion) }` from `readResponseFacts()` (`convex/responseControlCore.ts:219`) while preserving its `preparedWording` argument.

### 2. Pi runtime retains `thinking` on the canonical turn message while model-facing history excludes it everywhere

`piMission.ts` keeps one canonical reconstructed `AssistantMessage` for `piCommits` and `backendOutputJson` (parsed directly by both recovery paths at `piMission.ts:919, 1118`), derives `observableReplyJson` from that same message without `thinking` blocks (preserving the `rawArguments !== null` completeness guard at `piMission.ts:1567`), and `history.ts` enforces `event.kind !== "invocation_request_recorded"` across every model-facing `consult_mission_state` path while leaving admin/audit readers verbatim.

```ts
// convex/integrations/piMission.ts:1493–1583
// 1. Canonical Pi AssistantMessage (piCommits + backendOutputJson) retains thinking blocks:
if (c.type === "thinking") {
    return [{
        type: "thinking",
        thinking: c.thinking,
        ...(c.thinkingSignature ? { thinkingSignature: c.thinkingSignature } : {}),
        ...(c.redacted !== undefined ? { redacted: c.redacted } : {}),
    }];
}

// 2. Derived observable journal projection (part: "reply") excludes thinking and attaches rawArguments:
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

// convex/execution/history.ts — model-visible read boundary (all paths):
// 1. pinHistoryRead (lines 116–149): refuse `event.kind === "invocation_request_recorded"` for both new references and retained pins.
// 2. Cursor continuation & referenced-event lookup (lines 785–797): refuse `referenced.kind === "invocation_request_recorded"`.
// 3. Page reader loop (lines 821–835): `if (event.kind === "invocation_request_recorded") continue;`
//    skipping backfilled request events while advancing the bounded scan without leaking `part: "request"`.
```

### 3. Transport, profile keys, verified route bounds, and relay share one sampling and reservation contract

```ts
// convex/modelConfigurationSchema.ts:42 — additive optional field on `modelDescriptor`:
verifiedRouteMaxOutputTokens: v.optional(v.number()),

// convex/integrations/modelRouting.ts:143–183 — build `request` BEFORE `generation.temperature`:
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

// convex/integrations/modelInput.ts:167–209
export function preparePiModelPayload(
    payload: object,
    route: ModelRoute,
    options?: { explicitMaxTokens?: number }, // piMission.ts passes options?.maxTokens; piModelProfiles.ts omits
) {
    // uncappedBound = route.descriptor?.verifiedRouteMaxOutputTokens
    // uncappedAllowed = route.provider === undefined && options?.explicitMaxTokens === undefined && uncappedBound !== undefined
    // - If uncappedAllowed:
    //     delete max_tokens and max_completion_tokens from wire payload;
    //     effectiveMaxOutputTokens = uncappedBound
    // - Else:
    //     clampedCap = Math.min(options?.explicitMaxTokens ?? descriptorCap, nativeLimit ?? descriptorCap, descriptorCap)
    //     emit `max_tokens` if `max_completion_tokens` is absent from supportedParameters, else `max_completion_tokens` (delete other key);
    //     effectiveMaxOutputTokens = clampedCap
    // - Omit `temperature` key on wire whenever generation.temperature === undefined
}

// convex/integrations/modelInput.ts:406–410 (piInputProfileKey)
settings: args.nativeRoute ? modelCallSettings(args.nativeRoute).request : null,
temperature: args.nativeRoute
    ? (modelCallSettings(args.nativeRoute).generation.temperature ?? null)
    : null,
verifiedRouteMaxOutputTokens:
    args.nativeRoute?.descriptor?.verifiedRouteMaxOutputTokens ?? null,
nativeOutputPolicy: "model_context_v2",
```

- **Receipt ceiling check (`convex/execution/providerCallReceipts.ts:416`):** Validate `output <= (model.descriptor.verifiedRouteMaxOutputTokens ?? model.descriptor.maxTokens)` so uncapped new revisions validate against their verified route bound while historical revisions stay bounded by `model.descriptor.maxTokens`.
- **Unpinned `/endpoints` preparation (`convex/modelConfigurationActions.ts:160–248` & `convex/fixtures/browserModelMetadata.ts:11`):**
  - Fetch `/models/:slug/endpoints` on unpinned routes too (reusing the bounded metadata reader and failure settlement). Compute `verifiedRouteMaxOutputTokens` only when there is at least one active endpoint (`status === 0`) and **every** active endpoint has a finite positive integer `context_length` (and finite positive integer `max_completion_tokens` when non-null); otherwise leave `verifiedRouteMaxOutputTokens` `undefined`. Keep `descriptor.maxTokens` as `top_provider.max_completion_tokens` (or pinned endpoint ceiling) and keep requiring `"max_tokens"` in `supported_parameters`.
  - Extend `convex/fixtures/browserModelMetadata.ts` to serve deterministic `/models/:slug/endpoints` data so offline browser E2E runs stay green.
- **Qualification relay (`scripts/evaluations/workbench-browser/relay.mjs:430–495`):**
  - Extract a pure `validateAndReserveRelayRequest(payload, route, limits)` helper reading `route.provider`, `route.reasoningEffort`, and nested `route.descriptor` (`contextWindow`, `maxTokens`, `verifiedRouteMaxOutputTokens`, `supportedParameters`, `reasoning`).
  - Derive `reasoningActive` identically to `modelCallSettings()` (including reasoning-capable with no explicit effort), validate `temperature`, reject dual `max_tokens` + `max_completion_tokens`, allow omitted wire cap only when `!route.provider && descriptor.verifiedRouteMaxOutputTokens !== undefined`, and compute `reserve` using policy price maxima (`MODEL_MAX_INPUT_PRICE_PER_MILLION` / `MODEL_MAX_OUTPUT_PRICE_PER_MILLION`) and `reservedOutputTokens = wireCap ?? descriptor.verifiedRouteMaxOutputTokens`.
  - Exercise accepted and underfunded requests through `relay.mjs`'s existing injected-upstream test seam (live path, zero network).
- **Profile rollout:** Regenerate bundled `piInputProfiles.json` / `piInputProfileCatalog.json` and run the paginated refresh (`modelConfigurationActions.ts:361`) for configured and retained revisions before admitting `model_context_v2` routes.

### Affected File Map

```text
convex/
├── domain/
│   ├── workbenchContext.ts                 # preserve preparedWording, add options.phaseCleanModelResearch + typed admissionFacts
│   └── workbenchAgent.ts                   # workbenchV21Definition (post-Start clause split, v21 context, simulate alignment)
├── execution/
│   ├── agentDefinition.ts                  # optional typed admissionFacts on context() return
│   ├── agentCatalog.ts                     # register workbenchV21Definition as default + add workbenchV20Definition to supportedDefinitions()
│   ├── agentAuthorityCatalog.ts            # register v21 authority
│   ├── context.ts                          # compute frozen workbenchOperationAdmission once, return in build validator & handler
│   ├── conversations.ts                    # pass workbenchOperationAdmission into requireConversationCapacity (startTurn / appendQueuedToTurn)
│   ├── invocationLifecycle.ts              # pass frozen admission to agentToolSchemas at lines 592 & 629 and persist at line 660
│   ├── invokeAgentModel.ts                 # use invocation.workbenchOperationAdmission at line 180
│   ├── providerCallReceipts.ts             # validate output against verifiedRouteMaxOutputTokens ?? maxTokens at line 416
│   └── history.ts                          # hide invocation_request_recorded across pin, retained pin, cursor, and page reader
├── integrations/
│   ├── piMission.ts                        # retain thinking on canonical message; derive observableReplyJson; pass explicitMaxTokens & frozen admission to buildTools + agentToolSchemas
│   ├── modelRouting.ts                     # build request before generation.temperature; omit temperature when reasoningActive or unsupported
│   └── modelInput.ts                       # preparePiModelPayload uncapped vs explicit/pinned mode + piInputProfileKey model_context_v2
├── fixtures/
│   └── browserModelMetadata.ts             # serve deterministic /models/:slug/endpoints fixture
├── modelConfigurationSchema.ts             # add optional verifiedRouteMaxOutputTokens on modelDescriptor
├── modelConfigurationActions.ts            # fetch /endpoints on unpinned routes to compute verifiedRouteMaxOutputTokens
└── responseControlCore.ts                  # pass version-matched phaseCleanModelResearch alongside preparedWording
scripts/evaluations/workbench-browser/
└── relay.mjs                               # validateAndReserveRelayRequest (nested descriptor, reasoning temperature, policy-maxima reserve)
context/TECH.md                             # update line 228 traceability sentence
```

## Patterns to Follow

- **Versioned definition registration without mutating pinned versions:** Follow `workbenchV15Definition`–`workbenchV20Definition` in `convex/domain/workbenchAgent.ts:1271–1397`, register `v21` in `convex/execution/agentCatalog.ts:62` and `convex/execution/agentAuthorityCatalog.ts:144`, and add `workbenchV20Definition` to `supportedDefinitions()` (`agentCatalog.ts:180`).
- **Pre-projected operation admission:** Reuse `projectWorkbenchOperationAdmission()`'s `if ("toolAvailability" in domain) return domain` fast path (`workbenchAgent.ts:1053–1059`) and the existing `workbenchOperationAdmission` validator (`convex/domain/workbenchContracts.ts:47`).
- **Registry-wide and static boundary checks:** Preserve `scripts/check-execution-boundaries.ts` (Tier 1/2 rules, no plain-module `internal.*` cycles), `scripts/check-resource-policy.ts` (no literal token caps outside `convex/resourcePolicy.ts`), and `src/__tests__/convex/execution/operation-conformance.test.ts` (updating default-version `20` assertions to `21`).
- **Test seams to extend and add:**
  - `src/__tests__/convex/execution/pi-input-capacity.test.ts`: v21 `nativeToolSets` exhaustiveness using frozen `workbenchOperationAdmission`, `model_context_v2` profile calibration, pre-configured route and pinned historical conversation lookup.
  - `src/__tests__/convex/execution/workbench-summary-wording.test.ts` + rendered-contract snapshot test: `v21` `instructions`, `method(run)`, and `domain` JSON in unstarted idle `framing` vs non-idle/post-`Start` (preserving `research.summary` and documentary-support clauses, exercising modern post-Start `transmit_source_request` and empty-tool correction turns).
  - `src/__tests__/convex/execution/pi-native-transport-request-receipt.test.ts` & `journal.test.ts`: reverse line `656` to assert same-model `reasoning_details` replay while keeping reasoning-free `observableReplyJson`; cover signature-only blocks, crash recovery/reopen, compaction, storage cap, backfilled `invocation_request_recorded` skipped by `consult_mission_state` pagination + targeted continuation refused, and same marker visible via authorized audit reader.
  - `src/__tests__/convex/execution/pi-native-transport-compaction-capacity.test.ts`, `native-delivery-replay.test.ts` & `src/__tests__/convex/admin/model-configuration.test.ts`: unpinned wire omission with `verifiedRouteMaxOutputTokens`, historical revision keeping wire cap on refresh, compaction explicit cap, pinned `max_tokens` spelling, AI SDK one-shot keeping `descriptor.maxTokens` when ceilings differ, active/inactive/null endpoint bounds + fetch failure settlement, and relay accepted + underfunded refusal via injected-upstream test seam.

## Scope

In scope:
- New default `workbench_v1` `v21` definition (registered in `agentCatalog.ts` and `agentAuthorityCatalog.ts`, with `workbenchV20Definition` added to `supportedDefinitions()`) with single frozen `workbenchOperationAdmission` outside model-rendered bytes across all schema consumers, phase-clean `domain.research` during unstarted idle `framing`, post-launch clause split between `instructions` and `method(run)`, and Vitest rendered-contract snapshots.
- Retaining `thinking` blocks in `piMission.ts` reconstructed `AssistantMessage` (`piCommits` / `backendOutputJson`), deriving reasoning-free `observableReplyJson` from that same message, hiding `invocation_request_recorded` across all model-facing `consult_mission_state` paths (`history.ts`), omitting `temperature` in `modelCallSettings()` when reasoning is active or temperature is unsupported, and updating `context/TECH.md:228`.
- Adding optional `verifiedRouteMaxOutputTokens` on `modelDescriptor` (populated from active `/models/:slug/endpoints` on new unpinned routes, with `browserModelMetadata.ts` updated), gating uncapped wire omission in `preparePiModelPayload()` and `relay.mjs` on that verified bound while preserving `descriptor.maxTokens` for historical revisions and AI SDK one-shots, validating receipts against `verifiedRouteMaxOutputTokens ?? maxTokens`, and versioning `piInputProfileKey` (`model_context_v2` + `temperature` + `verifiedRouteMaxOutputTokens`).

Out of scope:
- Modifying `readResearchState()`, `researchStateValidator`, `consult_run_state` v3, UI queries (`convex/workbench.ts`, `convex/sourcesWorkspace.ts`), `responseCoherence.ts`, or pinned historical definitions `v4`–`v20`.
- Changing OpenRouter workspace guardrails, `max_price` ceilings, `require_parameters`, AI SDK structured `max_tokens` limits, or adding hardcoded per-model temperatures or token cutoffs.
- Introducing external prompt-management libraries.
