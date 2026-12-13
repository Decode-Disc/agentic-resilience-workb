---
type: request
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "f175784228d403ca5ffe4c00e99ffb09b3284e7a"
---

# Original Request: Workbench Model Contracts and OpenRouter Transport Cleanup

After committing the `framingChronology.ts` and `research-methods-v12` fixes (`f1757842`), start a `$rpi` `tdd` flow to resolve the remaining harness-contract and transport-layer defects exposed by paid qualification `framing-dated-v20-20261205b` (lot 1) and the subsequent architecture audit.

The desired outcome covers three areas while respecting [workbench-harness-development](../../skills/workbench-harness-development/SKILL.md) and keeping user-managed OpenRouter workspace guardrails as the provider-selection owner:

1. **Phase-clean model contracts for Workbench (`domain.research` and instructions):** Separate internal operation-admission plumbing from the domain contract presented to the model so framing-phase turns do not receive post-launch negative state (`controlAvailable: false`, `modernSources: false`, `nextCapability: null`, and four `applicable: false` post-launch actions `research_control_not_supported` / `stale_execution`) alongside `actions.start.applicable: true`, and evaluate cleaning up multi-phase `<instructions>` sprawl across `workbenchAgent.ts`. Add rendered-contract snapshot tests per phase in Vitest without introducing external prompt-management libraries (`neon-solutions/copybook` was evaluated and excluded as a DevRel snippet-copying tool).
2. **Multi-turn reasoning continuity and sampling on reasoning models:** Stop discarding `thinking` / `reasoning_details` blocks across intra-turn tool calls in `convex/integrations/piMission.ts` (`lines 1493–1516`) where `pi-ai` and OpenRouter/Z.AI expect them for interleaved tool-use thinking, and evaluate whether `convex/integrations/modelRouting.ts` (`line 150`) should force `temperature: 0` on reasoning-enabled models (`50/109` continuation turns in `framing-dated-v20-20261205b` returned `reasoning_tokens: 0`, including both `adjust_framing` calls on `ccc-balanced-repeat-3`).
3. **Eliminate unintended OpenRouter provider filtering via `max_completion_tokens`:** Stop forwarding `top_provider.max_completion_tokens` (`943717` on `z-ai/glm-5.3-flash`) as a wire `max_completion_tokens` floor that excludes lower-ceiling endpoints authorized in the user's OpenRouter workspace guardrails (such as first-party `z-ai/fp8` at `131072`), while preserving canonical `max_price` ceilings, `require_parameters`, and existing resource-policy and budget-reservation invariants.

## Source Pointers

- Repository root: `/home/abdwhb/projects/decoding-discontinuity/agentic-resilience-workbench-proto` (commit `f175784228d403ca5ffe4c00e99ffb09b3284e7a`)
- Domain projection and Workbench definitions: `convex/domain/workbenchContext.ts`, `convex/domain/researchState.ts`, `convex/domain/transitions.ts`, `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchCompletionAdmission.ts`, `convex/domain/workbenchResponseControlContracts.ts`
- Pi native execution and OpenRouter wire payload: `convex/integrations/piMission.ts`, `convex/integrations/piModelAdapter.ts`, `convex/integrations/piModelProfiles.ts`, `convex/integrations/modelInput.ts`, `convex/integrations/modelRouting.ts`, `convex/integrations/modelCapacity.ts`, `convex/modelConfigurationActions.ts`, `convex/qualificationCampaigns.ts`, `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js`
- Repository contracts and skills: `AGENTS.md`, `PRODUCT.md`, `context/TECH.md`, `.agents/skills/workbench-harness-development/SKILL.md`, `.agents/skills/workbench-evaluation/SKILL.md`
- Local qualification evidence (`framing-dated-v20-20261205b`, lot 1): `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v20-20261205b/lots/lot-1/automated-review-report.md`, plus raw artifacts under `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v20-20261205b/lots/lot-1/automated-review-evidence-a5927f7e766ce5043998d9496b77567bc03d4256ea1b6b05f704ac3b0d726f8f/` (`request-19.json`, `upstream-19.sse`, `nvidia-h20-supplied/published-backend.json`, `request-84.json`, `upstream-84.sse`, `request-85.json`, `upstream-85.sse`, `upstream-2.sse`, `request-3.json`)
- Official external references: `https://openrouter.ai/docs/guides/routing/provider-selection`, `https://openrouter.ai/docs/guides/best-practices/reasoning-tokens`, `https://openrouter.ai/blog/insights/reliability-failover/`, `https://docs.z.ai/guides/capabilities/thinking-mode`, `https://docs.z.ai/api-reference/llm/chat-completion`
