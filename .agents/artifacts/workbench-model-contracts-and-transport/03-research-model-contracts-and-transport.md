---
date: 2026-12-05T14:40:00+01:00
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "f175784228d403ca5ffe4c00e99ffb09b3284e7a"
topic: "Workbench Model Contracts and OpenRouter Transport"
type: research
tags: [research, workbench, pi-durable, openrouter, model-contracts]
status: complete
flow: tdd
---

# Research: Workbench Model Contracts and OpenRouter Transport

## Research Question

1. **Workbench context and `ResearchState` consumers:** In `convex/domain/workbenchContext.ts`, `convex/domain/researchState.ts`, and `convex/domain/transitions.ts`, which callers read the full `context` object and `research` fields (`controlAvailable`, `modernSources`, `nextCapability`, `actions.pause`/`resume`/`continuePreparation`/`usePrepared`, `sources`, `responseControl`)? How do `projectWorkbenchOperationAdmission`, `check_response_coherence`, `consult_run_state`, frontend queries, and existing tests depend on those fields during `framing` versus post-`Start` phases?
2. **Workbench instruction composition and version pinning:** In `convex/domain/workbenchAgent.ts`, how are `instructions` and `method(run)` assembled across `v4`–`v20`, what invariants govern immutable pinned versions, and how do `piInputProfiles.json`, `piInputProfileCatalog.json`, and `pi-input-capacity.test.ts` react when `instructions`, `method(run)`, or the rendered `domain` shape changes?
3. **Why `piMission.ts` strips `thinking` blocks and what breaks if they are kept:** In `convex/integrations/piMission.ts` (`lines 1493–1516`), `convex/integrations/piModelAdapter.ts`, `convex/execution/piStorageValidators.ts`, `convex/execution/piStore.ts`, and `convex/execution/observedReply.ts`, how are `AssistantMessage` content blocks validated, fragmented (`512 KiB` / `32 MiB` caps), compacted, streamed to UI (`visiblePiProgress`), retained for audit (`retainProviderReasoning`), and replayed across turns?
4. **How installed `@earendil-works/pi-ai` (`1.6.1`) handles `reasoning_details` and `temperature`:** In `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js` and `convex/integrations/piMission.ts` (`thinkingLevel: "off"` at line `1931`), how does `pi-ai` capture `reasoning` / `reasoning_details` from OpenRouter SSE streams into `ThinkingContent.thinkingSignature` and serialize them back in `convertMessages`, what happens when a previous turn's model differs or `reasoning_details` is absent, and how does `modelRouting.ts` (`lines 144–153`) determine `temperature` for `reasoning: true` models across `INITIAL_MODEL_CATALOG`?
5. **Where `descriptor.maxTokens` and `max_completion_tokens` are owned and enforced:** Across `convex/modelConfigurationActions.ts`, `convex/integrations/modelRouting.ts`, `convex/integrations/modelInput.ts`, `convex/integrations/modelCapacity.ts`, `convex/integrations/piModelProfiles.ts`, and `convex/qualificationCampaigns.ts`, where is `descriptor.maxTokens` populated from OpenRouter, where is `max_completion_tokens` / `effectiveMaxOutputTokens` sent or read, and which budget-reservation, context-sizing, or qualification-prerequisite checks depend on it?
6. **Interaction between OpenRouter endpoint metadata, `max_completion_tokens`, and workspace guardrails:** For the current catalog models (`z-ai/glm-5.3-flash`, `deepseek/deepseek-v4.1-flash-1017`), how do OpenRouter's `/models` `top_provider.max_completion_tokens` values compare against per-provider `/endpoints` ceilings, how does `preparePiModelPayload` combine `max_completion_tokens` with `provider.require_parameters` and `provider.max_price`, and what constraints in `AGENTS.md` and `context/TECH.md` apply to output token bounds?
7. **Existing test and static-check coverage:** Which tests in `src/__tests__/convex/execution/` and checks in `scripts/` currently assert Workbench prompt/context structure, `piMission` message persistence/replay, and OpenRouter wire payloads, and what contract gaps remain untested today?

## Research Methodology

This document describes the current system using facts from live code, installed `@earendil-works/pi-ai` and `@earendil-works/pi-durable` `1.6.1` packages, existing Vitest suites, static-check scripts, and live unauthenticated OpenRouter `/api/v1/models` and `/api/v1/models/:slug/endpoints` responses queried on `2026-12-05`. No Vitest suites were executed in this research step; test citations reflect files read directly.

## Summary

Three independent mechanisms produce the framing contradiction, zero-reasoning continuation turns, and unintended OpenRouter provider exclusion observed in `framing-dated-v20-20261205b`.

First, `readWorkbenchFacts` (`convex/domain/workbenchContext.ts`) feeds the exact same `context` object—including `modernSources: false` and the full `readResearchState()` output—into both internal tool-admission (`projectWorkbenchOperationAdmission`) and the model's prompt JSON (`domain`). During `framing`, `supportsResearchControl(run)` is `false`, so the model receives `controlAvailable: false`, `nextCapability: null`, and four `applicable: false` post-launch actions alongside `actions.start.applicable: true`, under a single shared `instructions` block that still carries post-launch documentary rules.

Second, `convex/integrations/piMission.ts:1493–1516` discards every `c.type === "thinking"` block before committing `AssistantMessage` to `pi-durable`, even though `visiblePiProgress`, `progressObservation`, `piStorage` fragmentation (`512 KiB` / `32 MiB`), `pi-durable` compaction, and `pi-ai`'s `transformMessages` / `convertMessages` already isolate UI streaming and support `reasoning_details` replay safely. Separately, `modelCallSettings` (`convex/integrations/modelRouting.ts:146–150`) forces `temperature: 0` for all models that list `"temperature"` in `supportedParameters`, including `reasoning: true` models.

Third, `convex/modelConfigurationActions.ts:237` stores OpenRouter's `top_provider.max_completion_tokens` (`943718` for `z-ai/glm-5.3-flash`, `384000` for `deepseek/deepseek-v4.1-flash-1017`) in `descriptor.maxTokens`, which `pi-ai` defaults into wire `max_completion_tokens` on every unpinned request. OpenRouter treats `max_completion_tokens` as an endpoint filter, silently eliminating 16 of 36 active `z-ai/glm-5.3-flash` endpoints (including first-party `z-ai/fp8` at `131072`) and 6 of 53 active `deepseek/deepseek-v4.1-flash-1017` endpoints before workspace guardrails apply, while five internal receipt and reservation gates currently require `effectiveMaxOutputTokens` to be a positive integer derived from the wire payload.

Implementation status (2026-12-06): the findings below describe the pre-change revision. The current contracts are owned by [TECH](../../../context/TECH.md#context-recovery-and-resource-accounting); implementation and validation are tracked in the [outline](05-structure-outline-model-contracts-and-transport.md). Real-model quality remains unqualified.

## Detailed Findings

### 1. `readWorkbenchFacts` couples internal tool admission to the model-facing `domain.research` payload

`readWorkbenchFacts` (`convex/domain/workbenchContext.ts:36–291`) calls `readResearchState` (`convex/domain/researchState.ts:43–205`) and writes `modernSources: run.sourcesProtocol === "sources_mission_v1"` (line `175`) and `research: { ...research, summary: formatResearchSummary(research) }` (line `197`) into `context`. The runtime passes that same `context` snapshot both to `projectWorkbenchOperationAdmission` and into the serialized `domain` JSON sent to the model.

```mermaid
flowchart LR
    RS["readResearchState()"] --> WF["readWorkbenchFacts()"]
    RS --> CRS["consult_run_state"]
    RS --> UI["convex/workbench.ts & sourcesWorkspace.ts"]
    WF --> POA["projectWorkbenchOperationAdmission()"]
    WF --> MP["Model prompt JSON (domain)"]
    WF --> RC["readResponseFacts() -> check_response_coherence"]
    WF --> HR["factsRevisionHash"]
```

During `framing`, `supportsResearchControl(run)` (`convex/domain/transitions.ts:57–68`) returns `false` because `run.startMode === "framed"` and `isDocumentaryResearchPhase("framing")` is `false`. As a result, `readResearchState` emits `controlAvailable: false`, `pauseReason: null`, `pauseRequested: false`, `sources: null`, `nextCapability: null`, and four `applicable: false` post-launch actions (`pause`, `resume`, `continuePreparation`, `usePrepared` with reasons `research_control_not_supported` or `stale_execution`) alongside `actions.start: { actor: "analyst_only", applicable: true, reason: null }`.

| Consumer | File and lines | Fields read | Depends on `readWorkbenchFacts`? |
| --- | --- | --- | --- |
| Tool admission | `convex/domain/workbenchAgent.ts:1053–1097`, `invocationLifecycle.ts:660` | `snapshot.research?.controlAvailable`, `snapshot.modernSources`, `snapshot.framing`, `snapshot.availableMaterials`, `snapshot.documentaryPreparation?.settledNeedIds`, `snapshot.responseControl?.reminder` | Yes (`workbenchDefinition.context`) |
| Completion admission | `convex/domain/workbenchCompletionAdmission.ts:20–28` | `responseControl.policy`, `factsRevisionHash` | Yes (`workbenchDefinition.context`) |
| Coherence check | `convex/responseControlCore.ts:219–283` | Full `facts.context` (minus `factsRevisionHash`), plus `framingWrite`, `chronology`, `operations` | Yes (`readWorkbenchFacts`) |
| `consult_run_state` | `convex/execution/commonOperations.ts:121`, `operations.ts:772` | Full `readResearchState(ctx, run)` | No (calls `readResearchState` directly) |
| Frontend queries | `convex/workbench.ts:819–870`, `convex/sourcesWorkspace.ts:398` | `research.controlAvailable`, `research.actions.usePrepared.applicable`, `research.actions.start.reason`, `formatResearchSummary(research)` | No (calls `readResearchState` directly) |
| Revision hash | `convex/domain/workbenchContext.ts:261–284` | `context.research` (plus `company`, `framing`, `analystRequests`, `availableMaterials`, `documentaryPreparation`) | Internal to `readWorkbenchFacts` |

#### Testing Patterns

`workbench-authority.test.ts:80` and `workbench-approvals.test.ts:492–560` construct or read `domain.research.controlAvailable` directly to test approval tool gating. `workbench-summary-wording.test.ts:38–99, 263` asserts `readWorkbenchFacts` output and `domain.research.summary` wording. `research-state.test.ts` and `sources-completion.test.ts` assert `readResearchState` fields directly. No existing test snapshots the complete rendered `domain` payload sent to the model per phase.

### 2. `workbenchAgent.ts` layers `v4`–`v20` via `replaceRetained`, and native input profiles pin exact `instructions` per version

`workbenchDefinition` (`v4`, `convex/domain/workbenchAgent.ts:710–713`) joins `workbenchMethodInstructions` (lines `97–109`) and `workbenchConversationInstructions` (lines `342–351`). Starting at `directedWorkbenchDefinition` (`v5`, lines `1114–1130`), four `phaseInstructions` moved into `method(run)` (which branches on `run.fixedFramingRevisionId`), but `instructions` still retains post-launch documentary and control guidance (`consult_prepared_material`, `search_available_material`, `read_in_context`, `After launch, explain the actual persisted work...`) on every `framing` turn.

```text
v4 workbenchDefinition (instructions = method + conversation)
 └─ v5 directedWorkbenchDefinition (strips 4 phaseInstructions; adds method(run) branching on fixedFramingRevisionId)
     └─ v6..v14 (spreads + framingContractCorrections + framingAttributionMethod + referenced saved-material wording)
         └─ v15 (replaceRetained on instructions: Start authority + availability; strips Start line from method)
             └─ v16..v19 (replaceRetained on method: uncertaintyMethod -> conditional clarification)
                 └─ v20 workbenchV20Definition (active default in agentCatalog.ts:62; research-methods-v12; v20UncertaintyMethod)
```

All versions `v4`–`v20` plus `workbenchMethodControlDefinition` remain registered in `convex/execution/agentCatalog.ts:23–68` so historical conversations keep their pinned contracts. `prepareNativeProfiles` (`convex/integrations/piModelProfiles.ts:154–296`) iterates `registeredAgentDefinitions()` and each `definition.nativeToolSets`, hashing `instructions`, tool schemas, `definitionVersion`, `nativeConversation`, `contextRendering`, `completionTransport`, and `nativeRoute` into `piInputProfileKey` (with `prompt: ""`).

- Changing `instructions` or tool schemas on an existing version alters its `piInputProfileKey` and invalidates retained profiles for pinned runs.
- Introducing a new version (`v21`) is additive under `nativeProfileCatalogueRevision` (`convex/integrations/modelRouting.ts:33–53`) and `mergeRetainedPiInputProfiles` (`lines 56–91`), which preserves all unchanged baseline keys under the exact installed SDK tuple (`pi-ai@1.6.1`, `pi-durable@1.6.1`, `chord@1.6.1`).
- Changing `method(run)` or runtime `domain` JSON does not alter `piInputProfileKey` (which calibrates `prompt: ""`), though `pi-input-capacity.test.ts:320–410` feeds synthetic snapshots (`{ framing, modernSources, research: { controlAvailable }, ... }`) to `agentToolSchemas` to assert every runtime tool set matches `nativeToolSets`.

#### Testing Patterns

`pi-input-capacity.test.ts:300–410` verifies `nativeToolSets` exhaustiveness against synthetic snapshots and `lines 640–700` verifies profile carry-forward and `mergeRetainedPiInputProfiles`. `agent-skills.test.ts` and `workbench-framing-completion.test.ts` verify skill binding and framing completion rules, but no test snapshots rendered `instructions` + `method(run)` per phase.

### 3. `piMission.ts` drops `thinking` blocks before `pi-durable` persistence, though UI, storage, and compaction already isolate them

In `convex/integrations/piMission.ts:1479–1516`, `piMission` rebuilds the `AssistantMessage` returned by `pi-ai` before passing it to `pi-durable`. Lines `1493–1516` keep only `c.type === "text"` and `c.type === "toolCall"` and discard every `c.type === "thinking"` block (`if (c.type !== "toolCall") return [];`).

Downstream layers already separate or handle `thinking` blocks without relying on that strip:

| Boundary | File and lines | Current behavior with `thinking` blocks |
| --- | --- | --- |
| Live UI progress | `convex/integrations/piModelAdapter.ts:55–75` | `visiblePiProgress` drops `thinking_start`, `thinking_delta`, `thinking_end` and filters `block.type !== "thinking"` from `partial.content` |
| Published preview | `convex/integrations/piMission.ts:1966–1976` | `progressObservation` extracts only `part.type === "text"` for `piStore.publishPreview` |
| Admin reasoning audit | `convex/integrations/piMission.ts:1355–1356, 1420–1427`, `observedReply.ts:39–52` | Collects text deltas via `piReasoningDelta` (`piToolArguments.ts:11–26`) and writes to `retainedTexts` (`part: "reasoning"`), catching errors without failing the turn |
| Commit validation & fragmentation | `convex/execution/piStorageValidators.ts:20–29`, `piStorage.ts:107–127`, `piStore.ts:90, 381–384, 445–446` | `piCommits` stores opaque JSON strings; commits over `PI_COMMIT_MAX_BYTES` (`512 KiB`) auto-fragment into `retainedTexts` via `stageCommit`, bounded by `PI_SESSION_MAX_BYTES` (`32 MiB`) |
| Context compaction | `node_modules/@earendil-works/pi-durable/dist/harness/compaction.js:331–335` | Explicitly omits `thinking` blocks when rendering transcripts for the compaction summarizer |

#### Testing Patterns

`pi-native-transport-request-receipt.test.ts:1742–1795` tests `visiblePiProgress` stripping `thinking_delta` and remapping `text_delta` indices, and tests that a failed `retainProviderReasoning` write preserves receipts. No test verifies committing or replaying `thinking` blocks across intra-turn tool calls.

### 4. Installed `@earendil-works/pi-ai` (`1.6.1`) already captures and replays `reasoning_details`, while `modelRouting.ts` forces `temperature: 0`

In `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js`, SSE parsing and message serialization already implement OpenRouter and Z.AI interleaved thinking replay:

```text
SSE chunk (choice.delta)
  ├─ reasoning_content | reasoning | reasoning_text -> ensureThinkingBlock(fieldName), append thinking text
  └─ reasoning_details[] -> ensureThinkingBlock(""), appendOpenAIReasoningDetail(streamedReasoningDetails)
       └─ on block end -> block.thinkingSignature = JSON.stringify(streamedReasoningDetails)

Next request (convertMessages)
  ├─ transformMessages (transform-messages.js:87–104):
  │    isSameModel = provider && api && model match
  │    if !isSameModel -> drop thinking blocks
  │    if isSameModel  -> keep blocks with redacted || thinkingSignature || non-empty thinking
  └─ openai-completions.js:982–1060:
       parseOpenAIReasoningDetails(block.thinkingSignature) -> assistantMsg.reasoning_details
       else if raw field signature -> assistantMsg[signature] = thinking text
```

`piMission.ts:1931, 2002, 2008` configures `pi-durable` with `thinkingLevel: "off"` because OpenRouter reasoning parameters are injected directly by `modelCallSettings` (`convex/integrations/modelRouting.ts:165–180`) via `request.reasoning: { enabled, effort, exclude: false }`. Setting `thinkingLevel: "off"` stops `pi-durable` from passing `options.reasoning` to `pi-ai`, but does not disable `pi-ai`'s SSE capture of `reasoning_details` or `convertMessages` replay of persisted `thinking` blocks.

Separately, `modelCallSettings` (`convex/integrations/modelRouting.ts:146–150`) sets `temperature: 0` whenever `descriptor.supportedParameters` is absent or includes `"temperature"`. Both models in `INITIAL_MODEL_CATALOG` (`z-ai/glm-5.3-flash` and `deepseek/deepseek-v4.1-flash-1017`) advertise `"temperature"` in `supported_parameters` alongside `"reasoning"`, so both currently receive `temperature: 0` on every call.

#### Testing Patterns

No existing test asserts `reasoning_details` replay across multi-turn tool calls or verifies `temperature` selection for `reasoning: true` versus `reasoning: false` models.

### 5. `descriptor.maxTokens` drives both wire `max_completion_tokens` and five internal reservation gates

`convex/modelConfigurationActions.ts:237` populates `descriptor.maxTokens` from OpenRouter's `/models` `top_provider.max_completion_tokens` (or from `endpoint.max_completion_tokens` at line `182` when `args.provider` is pinned). That value flows through `pi-ai` onto the wire and back into five internal checks:

```text
OpenRouter /models (top_provider.max_completion_tokens)
  └─ modelConfigurationActions.ts:237 -> descriptor.maxTokens
      └─ piModelProfiles.ts:61 -> configuredNativeModel().maxTokens
          └─ piMission.ts:1344–1350 (options.maxTokens is undefined on normal turns)
              └─ pi-ai simple-options.js:36 -> clampMaxTokensToContext(model, context, model.maxTokens)
                  └─ pi-ai openai-completions.js:600 -> params.max_completion_tokens
                      └─ modelInput.ts:167–209 preparePiModelPayload()
                           ├─ wire payload: max_completion_tokens = min(native, descriptor.maxTokens)
                           └─ effectiveMaxOutputTokens = prepared.max_completion_tokens ?? prepared.max_tokens
```

Five internal paths currently require `effectiveMaxOutputTokens` to be a positive safe integer `<= model.descriptor.maxTokens`:

1. `convex/integrations/piModelProfiles.ts:269–287`: `prepareNativeProfiles` throws `"Native profile preparation failed"` if `profile.effectiveMaxOutputTokens === undefined`.
2. `convex/execution/invokeAgentModel.ts:398–402`: rejects missing or `< 1` `effectiveMaxOutputTokens`.
3. `convex/execution/invocationLifecycle.ts:346–348`: validates `1 <= request.effectiveMaxOutputTokens <= descriptor.maxTokens`.
4. `convex/execution/providerCallReceipts.ts:403–420`: for `pi-durable`, requires `request.effectiveMaxOutputTokens` (`1 <= output <= model.descriptor.maxTokens`) and assigns `capacity.maxTokens = output` for budget reservation (`qualificationUsage.ts:24`, `qualificationCampaignPolicy.ts:708, 836, 959`).
5. `convex/qualificationCampaigns.ts:186–208`: reads `nativeInputProfiles.effectiveMaxOutputTokens` to compute `qualificationModelReservationUsd`.

#### Testing Patterns

`pi-input-capacity.test.ts:654–680` tests `preparePiModelPayload` clamping `max_tokens` and `max_completion_tokens` to `descriptor.maxTokens` and returning `effectiveMaxOutputTokens`. `pi-native-transport-compaction-capacity.test.ts:273, 306, 424–431` and `native-delivery-replay.test.ts:1316, 1366` assert that wire `max_completion_tokens` equals `effectiveMaxOutputTokens`.

### 6. Sending `top_provider.max_completion_tokens` as wire `max_completion_tokens` excludes active OpenRouter endpoints before workspace guardrails apply

Live OpenRouter metadata queried on `2026-12-05` shows a large mismatch between `/api/v1/models` `top_provider.max_completion_tokens` and individual `/api/v1/models/:slug/endpoints` ceilings for both catalog models:

| Model | `/models` `top_provider.max_completion_tokens` | Active endpoints (`status: 0`) | Endpoints excluded by `top_provider` ceiling | Notable excluded endpoints |
| --- | --- | --- | --- | --- |
| `z-ai/glm-5.3-flash` | `943718` | `36` (`37` listed) | `18` (`16` below `943717`) | `z-ai/fp8` (`131072`), `baseten/fp8` (`131072`), `mistral` (`131072`), `venice` (`131072`), `siliconflow/fp8` (`262144`), `inference-net/us` (`262144`), `together` (`943717`) |
| `deepseek/deepseek-v4.1-flash-1017` | `384000` | `53` (`56` listed) | `6` | `baseten` (`262144`), `baseten/fast` (`262144`), `venice/fp8` (`262144`), `pareto-inference/fp8` (`131072`), `primeintellect` (`131072`), `featherless/fp8` (`32768`) |

`z-ai/glm-5.3-flash` also omits `"max_completion_tokens"` from `supported_parameters` (advertising `"max_tokens"` instead), yet `pi-ai` sends `max_completion_tokens` (`openai-completions.js:600`) and OpenRouter applies it as a provider-selection filter alongside `provider: { require_parameters: true, max_price: { prompt: MODEL_MAX_INPUT_PRICE_PER_MILLION, completion: MODEL_MAX_OUTPUT_PRICE_PER_MILLION } }` (`modelRouting.ts:154–164`). When `max_completion_tokens` is sent at `943717`–`943718`, OpenRouter filters out every endpoint with a lower ceiling (including first-party `z-ai/fp8`) before the user's workspace guardrails and price routing select among remaining providers.

Policy constraints governing any change: `AGENTS.md` (Resource Policy and Adaptive Execution) prohibits inventing arbitrary token cutoffs or shadow limits and requires keeping legitimate tunable bounds in `convex/resourcePolicy.ts`. `scripts/check-resource-policy.ts:40–53` statically enforces this by rejecting literal assignments to `maxTokens`, `maxOutputTokens`, `max_tokens`, and `max_completion_tokens` outside `convex/resourcePolicy.ts`.

#### Testing Patterns

No test currently checks that unpinned OpenRouter payloads avoid filtering out lower-ceiling endpoints while preserving `providerCallReceipts` and `qualificationCampaigns` budget-reservation invariants.

### 7. Static checks and existing Vitest suites guard import tiers and resource literals, leaving four contract gaps untested

Two static checks in `scripts/` constrain changes across these boundaries:

- `scripts/check-execution-boundaries.ts`: bans heavy runtime imports (`@earendil-works/pi-ai`, `zod`, `ai`, etc.) from Tier 1 (`piStore.ts`, `piControl.ts`, `piControlReads.ts`, `providerCallReceipts.ts`) and Tier 2 (`operations.ts`, `invocationLifecycle.ts`, `invocationResponseAdoption.ts`), and bans plain Convex modules from exporting `const` values referencing `internal.*`.
- `scripts/check-resource-policy.ts`: bans literal values on resource properties (`maxTokens`, `maxOutputTokens`, `max_tokens`, `max_completion_tokens`, `timeoutMs`, etc.) outside `convex/resourcePolicy.ts`.

Four contract gaps have no automated Vitest coverage today:

1. Phase-specific rendered-contract snapshots (`instructions`, `method(run)`, and `domain` JSON for `framing` versus post-`Start` phases).
2. Multi-turn `thinking` / `reasoning_details` persistence in `piMission.ts` and replay into the next OpenRouter request.
3. `temperature` handling for `reasoning: true` versus `reasoning: false` models in `modelCallSettings`.
4. Unpinned OpenRouter output-limit wire behavior versus `effectiveMaxOutputTokens` budget reservation.

## Code References

Coverage below lists the key files traced for all seven questions (not every file in `convex/execution/`).

- **Workbench context, state, and instructions:**
  - `convex/domain/workbenchContext.ts` (`readWorkbenchFacts`, lines `36–291`)
  - `convex/domain/researchState.ts` (`readResearchState`, `formatResearchSummary`, lines `43–340`)
  - `convex/domain/transitions.ts` (`supportsResearchControl`, `isDocumentaryResearchPhase`, lines `44–68`)
  - `convex/domain/workbenchAgent.ts` (`workbenchMethodInstructions`, `workbenchConversationInstructions`, `workbenchDefinition.context`, `projectWorkbenchOperationAdmission`, `v5`–`v20` definitions, lines `88–109`, `342–351`, `710–734`, `1053–1416`)
  - `convex/domain/workbenchCompletionAdmission.ts` (`projectWorkbenchCompletionAdmission`, lines `20–28`)
  - `convex/domain/workbenchResponseControlContracts.ts` (`coherenceRequest`, lines `135–162`)
  - `convex/responseControlCore.ts` (`readResponseFacts`, lines `159–300`)
  - `convex/execution/agentCatalog.ts` (registered versions `v4`–`v20`, lines `23–68`)
  - `convex/execution/commonOperations.ts:121`, `convex/execution/operations.ts:772`, `convex/workbench.ts:819–870`, `convex/sourcesWorkspace.ts:398`
- **Pi execution, thinking handling, and storage:**
  - `convex/integrations/piMission.ts` (`streamSimple`, `onPayload`, `visiblePiProgress`, `retainProviderReasoning`, `AssistantMessage` reconstruction, `thinkingLevel: "off"`, `progressObservation`, lines `1334–1524`, `1928–2014`)
  - `convex/integrations/piModelAdapter.ts` (`visiblePiProgress`, lines `55–75`)
  - `convex/execution/observedReply.ts` (`retainProviderReasoning`, lines `39–52`)
  - `convex/integrations/piStorage.ts:85–140`, `convex/execution/piStore.ts:90, 381–384, 445–446`, `convex/execution/piStorageValidators.ts:20–29`
  - `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js` (`stream`, `buildParams`, `convertMessages`, lines `140–200`, `385–460`, `594–603`, `970–1070`)
  - `node_modules/@earendil-works/pi-ai/dist/api/transform-messages.js` (`transformMessages`, lines `63–115`)
  - `node_modules/@earendil-works/pi-ai/dist/api/simple-options.js` (`clampMaxTokensToContext`, `buildBaseOptions`, lines `13–57`)
  - `node_modules/@earendil-works/pi-durable/dist/harness/compaction.js:93–133, 331–335`
- **Model configuration, routing, capacity, and reservations:**
  - `convex/modelConfigurationActions.ts` (`prepareModel`, `descriptor.maxTokens`, lines `170–260`)
  - `convex/integrations/modelRouting.ts` (`INITIAL_MODEL_CATALOG`, `modelCallSettings`, `mergeRetainedPiInputProfiles`, lines `33–184`)
  - `convex/integrations/modelInput.ts` (`preparePiModelPayload`, lines `167–209`)
  - `convex/integrations/modelCapacity.ts` (`preparationModelOutputLimit`, lines `11–22`)
  - `convex/integrations/piModelProfiles.ts` (`configuredNativeModel`, `prepareNativeProfiles`, lines `48–296`)
  - `convex/execution/providerCallReceipts.ts:385–422`, `convex/execution/invocationLifecycle.ts:346–348, 657–667`, `convex/execution/invokeAgentModel.ts:398–402`, `convex/qualificationCampaigns.ts:170–208`, `convex/resourcePolicy.ts:159–160`
- **Tests and static checks:**
  - `src/__tests__/convex/execution/pi-input-capacity.test.ts:300–410, 640–700`
  - `src/__tests__/convex/execution/pi-native-transport-request-receipt.test.ts:234, 1742–1795`
  - `src/__tests__/convex/execution/pi-native-transport-compaction-capacity.test.ts:273, 306, 424–431`
  - `src/__tests__/convex/execution/workbench-authority.test.ts:80`, `workbench-approvals.test.ts:492–560`, `workbench-summary-wording.test.ts:38–99, 263`
  - `scripts/check-execution-boundaries.ts`, `scripts/check-resource-policy.ts`
- **External references:**
  - OpenRouter provider selection: `https://openrouter.ai/docs/guides/routing/provider-selection`
  - OpenRouter reasoning tokens: `https://openrouter.ai/docs/guides/best-practices/reasoning-tokens`
  - Z.AI thinking mode & chat completion API: `https://docs.z.ai/guides/capabilities/thinking-mode`, `https://docs.z.ai/api-reference/llm/chat-completion`

## Architecture Documentation

Workbench runs on `pi-durable` (`1.6.1`) backed by Convex tables (`piSessions`, `piCommits`, `retainedTexts`, `agentInvocations`, `agentInvocationPayloads`). Each turn assembles a system message from static `definition.instructions`, dynamic `definition.method(run)`, and serialized `domain` JSON produced by `definition.context`. Operation admission (`projectWorkbenchOperationAdmission`) and completion admission (`projectWorkbenchCompletionAdmission`) are projected from that same snapshot at invocation creation time and persisted on `agentInvocations`. External LLM transport flows through `pi-ai`'s `openai-completions` driver with `onPayload` interception (`preparePiModelPayload`) injecting OpenRouter `provider`, `reasoning`, `temperature`, and `usage` fields before `lifecycle.beforeDispatch` records the exact request JSON and `effectiveMaxOutputTokens` used by `providerCallReceipts` for budget reservation.

## Open Questions

None.
