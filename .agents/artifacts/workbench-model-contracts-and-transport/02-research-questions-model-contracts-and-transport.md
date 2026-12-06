---
type: research-questions
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "f175784228d403ca5ffe4c00e99ffb09b3284e7a"
flow: tdd
---

# Research Questions: Workbench Model Contracts and OpenRouter Transport

## Key Context Pointers

- Repository: `Decode-Disc/agentic-resilience-workb` at `f175784228d403ca5ffe4c00e99ffb09b3284e7a`
- Contracts and authority: `AGENTS.md`, `PRODUCT.md`, `context/TECH.md`, `.agents/skills/workbench-harness-development/SKILL.md`, `.agents/skills/workbench-evaluation/SKILL.md`
- Domain and Workbench agent modules: `convex/domain/workbenchContext.ts`, `convex/domain/researchState.ts`, `convex/domain/transitions.ts`, `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchCompletionAdmission.ts`, `convex/domain/workbenchResponseControlContracts.ts`
- Pi execution, storage, and OpenRouter routing: `convex/integrations/piMission.ts`, `convex/integrations/piModelAdapter.ts`, `convex/integrations/piModelProfiles.ts`, `convex/integrations/modelInput.ts`, `convex/integrations/modelRouting.ts`, `convex/integrations/modelCapacity.ts`, `convex/modelConfigurationActions.ts`, `convex/execution/piStorageValidators.ts`, `convex/execution/piStore.ts`, `convex/qualificationCampaigns.ts`, `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js`
- Existing test and verification surfaces: `src/__tests__/convex/execution/agent-skills.test.ts`, `src/__tests__/convex/execution/pi-input-capacity.test.ts`, `src/__tests__/convex/execution/workbench-framing-completion.test.ts`, `src/__tests__/convex/execution/operation-conformance.test.ts`, `scripts/check-execution-boundaries.ts`
- Local qualification traces: `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v20-20261205b/lots/lot-1/` (`automated-review-report.md`, `request-19.json`, `upstream-19.sse`, `request-84.json`, `upstream-84.sse`, `request-85.json`, `upstream-85.sse`, `upstream-2.sse`, `request-3.json`)
- Official docs: `https://openrouter.ai/docs/guides/routing/provider-selection`, `https://openrouter.ai/docs/guides/best-practices/reasoning-tokens`, `https://docs.z.ai/guides/capabilities/thinking-mode`, `https://docs.z.ai/api-reference/llm/chat-completion`

Three boundaries connect the observed defects:

```text
1. Framing contract
   readResearchState() ─▶ workbenchContext.ts ─┬─▶ projectWorkbenchOperationAdmission()
                                               ├─▶ model prompt JSON (domain.research)
                                               └─▶ check_response_coherence / consult_run_state

2. Multi-turn thinking replay
   OpenRouter SSE (reasoning_details) ─▶ pi-ai ─▶ piMission.ts (strips "thinking") ─▶ pi-durable ─▶ next request

3. Output-limit routing filter
   OpenRouter /models (top_provider.max_completion_tokens) ─▶ modelConfigurationActions.ts
     ─▶ preparePiModelPayload() (max_completion_tokens) ─▶ OpenRouter endpoint filter
```

## Questions

1. **Workbench context and `ResearchState` consumers:** In `convex/domain/workbenchContext.ts`, `convex/domain/researchState.ts`, and `convex/domain/transitions.ts`, which callers read the full `context` object and `research` fields (`controlAvailable`, `modernSources`, `nextCapability`, `actions.pause`/`resume`/`continuePreparation`/`usePrepared`, `sources`, `responseControl`)? Specifically, how do `projectWorkbenchOperationAdmission` (`workbenchAgent.ts`), `check_response_coherence` (`workbenchCompletionAdmission.ts` / `workbenchResponseControlContracts.ts`), `consult_run_state`, frontend queries, and existing tests depend on those fields during `framing` versus post-`Start` phases?
2. **Workbench instruction composition and version pinning:** In `convex/domain/workbenchAgent.ts`, how are `instructions` and `method(run)` assembled across `v4`–`v20` (including the `replaceRetained` chain from `v14` through `v20`), what invariants govern immutable pinned versions (`v4`–`v19` and `v20`), and how do `piInputProfiles.json`, `piInputProfileCatalog.json`, and `pi-input-capacity.test.ts` react when `instructions`, `method(run)`, or the rendered `domain` shape changes?
3. **Why `piMission.ts` strips `thinking` blocks and what breaks if they are kept:** In `convex/integrations/piMission.ts` (`lines 1493–1516`), `convex/integrations/piModelAdapter.ts`, `convex/execution/piStorageValidators.ts`, `convex/execution/piStore.ts`, and `convex/execution/observedReply.ts`, how are `AssistantMessage` content blocks validated, fragmented (`512 KiB` / `32 MiB` caps), compacted, streamed to UI (`visiblePiProgress`), retained for audit (`retainProviderReasoning`), and replayed across turns or across conversation turns?
4. **How installed `@earendil-works/pi-ai` (`1.6.1`) handles `reasoning_details` and `temperature`:** In `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js` and `convex/integrations/piMission.ts` (`thinkingLevel: "off"` at line `1931`), how does `pi-ai` capture `reasoning` / `reasoning_details` from OpenRouter SSE streams into `ThinkingContent.thinkingSignature` and serialize them back in `convertMessages`, what happens when a previous turn's provider differs or `reasoning_details` is absent, and how does `modelRouting.ts` (`lines 144–153`) determine `temperature` for `reasoning: true` models across `INITIAL_MODEL_CATALOG`?
5. **Where `descriptor.maxTokens` and `max_completion_tokens` are owned and enforced:** Across `convex/modelConfigurationActions.ts`, `convex/integrations/modelRouting.ts`, `convex/integrations/modelInput.ts` (`preparePiModelPayload`), `convex/integrations/modelCapacity.ts`, `convex/integrations/piModelProfiles.ts`, and `convex/qualificationCampaigns.ts`, where is `descriptor.maxTokens` populated from OpenRouter, where is `max_completion_tokens` / `effectiveMaxOutputTokens` sent or read, and which budget-reservation, context-sizing, or qualification-prerequisite checks depend on it?
6. **Interaction between OpenRouter endpoint metadata, `max_completion_tokens`, and workspace guardrails:** For the current catalog models (`z-ai/glm-5.3-flash`, `deepseek/deepseek-v4.1-flash-1017`), how do OpenRouter's `/models` `top_provider.max_completion_tokens` values compare against per-provider `/endpoints` ceilings, how does `preparePiModelPayload` combine `max_completion_tokens` with `provider.require_parameters` and `provider.max_price`, and what constraints in `AGENTS.md` (Resource Policy and Adaptive Execution) and `context/TECH.md` apply to output token bounds?
7. **Existing test and static-check coverage:** Which tests in `src/__tests__/convex/execution/` (`agent-skills.test.ts`, `pi-input-capacity.test.ts`, `workbench-framing-completion.test.ts`, `operation-conformance.test.ts`, and related `pi*` / `model*` tests) and checks in `scripts/` (`check-execution-boundaries.ts`, `check-resource-policy.ts`) currently assert Workbench prompt/context structure, `piMission` message persistence/replay, and OpenRouter wire payloads, and what contract gaps remain untested today?
