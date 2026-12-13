---
type: request
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b197014f2d570c6636c597baf1f8a93bdfb98ad0"
---

# Original Request: Framing v19 Qualification Corrections

Fix the defects surfaced by live qualification `framing-dated-v19-20261204b` (lot 1 on `executionSurface: "backend"`, `mode: "live"`, nine scenarios = three repetitions each of CCC, NVIDIA, and Adobe, 82 calls using `z-ai/glm-5.3-flash`, `$0.06085` settled, plus automated Pi reviewer `openai/gpt-6.2-sol` interrupted at attempt 44) through an RPI TDD flow. The working tree carries uncommitted Workbench v19 seven-phase and cross-phase review corrections on top of commit `b197014f2d570c6636c597baf1f8a93bdfb98ad0`.

## Desired Result

1. **Deterministic chronology and post-save publication checks.** Relying on `agent-skills/workbench-framing/references/event-chronology.md` alone failed on CCC (`ccc-balanced` skipped the Q3 PDF without justification; `ccc-balanced-repeat-2` and `ccc-balanced-repeat-3` called October 15 the newest announcement despite October 29 Q3 and November 13 coverage; `ccc-balanced-repeat-3` left "known leads not yet read" inside persisted `content.scope` after reading them). Keep `adjust_framing` non-blocking on chronology, stop writing transient "not yet read" execution state into durable `content.scope`, and add deterministic publication-time checks (exposing unread competing leads, post-save documentary reads, and observed `DocumentDates` to response control or completion gating).
2. **Workbench v20 framing contract, described Zod 4 schema, multi-error diagnostics, and method alignment.**
   - Define the `adjust_framing` v20 input schema once in Zod 4 (`convex-helpers/server/zod4` `zodToConvex` and `zid`) with `.describe()` annotations preserved into draft-7 JSON Schema for Pi (`modelInput.ts` and `piModelAdapter.ts`), leaving historical v1–v19 definitions intact.
   - Replace the redundant `commonQuestionIds` and `candidates[].questionIds` arrays with an optional `candidateId` directly on each question in `content.questions` (omitted means common; present ties the question to that candidate), making duplicate or missing question assignment impossible by shape.
   - Rename `kind: "open"` to `kind: "unresolved_event"` end-to-end across Workbench v20 tool input, stored revisions, write receipts, and state projections, keeping historical `"open"` revisions readable through a single compatibility predicate in `convex/domain/framingCondition.ts` (without silent input-to-storage renaming).
   - Overhaul validation diagnostics in `convex/domain/framingProvenance.ts` and `convex/domain/framingCore.ts`: collect all validation failures in one pass instead of fail-fast cascades; replace every bare `executionError("framing_event_basis_invalid")` with explicit `{ path, expected }` entries; name offending values, valid `candidates[].id` options, and matched forbidden rationale substrings; explicitly state "without surrounding quotation marks" on verbatim excerpt and phrase errors.
   - Align `agent-skills/workbench-framing/SKILL.md` and `agent-skills/workbench-framing/examples/worked-cases.md` so the choice between `public`, `analyst`, and `unresolved_event` is unambiguous and a newer non-workflow document (such as financial or valuation commentary in Adobe repeats 2 and 3) stays economic context rather than a second workflow event candidate.
3. **Automated reviewer resilience on transient provider errors.** In `scripts/evaluations/workbench-browser/campaign-review.ts`, a single explicit provider stream error (`stopReason: "error"`, observed on attempt 44 of 60 in `framing-dated-v19-20261204b` with `$3.28` left in an open reservation) aborted the whole Pi review session without recovery. Keep the safety reservation on the failed attempt, and allow bounded retries under a fresh `attemptKey` within remaining mandate request, dollar, and time limits.

## Settled Decisions

- Use `kind: "unresolved_event"` end-to-end for Workbench v20 (input, storage, receipt, and projection), with read-only historical support for `"open"`; do not silently translate `"unresolved_event"` back to `"open"` at write time.
- Author the described v20 `adjust_framing` schema in Zod 4 using the installed `convex-helpers/server/zod4` (`zodToConvex` and `zid`) without upgrading dependencies.
- Keep `adjust_framing` non-blocking on competing-lead chronology; enforce chronology consistency and post-save reconciliation at publication/response control instead.
- Handle closure of `framing-dated-v19-20261204b` separately unless requested; any new paid qualification requires a new mandate and explicit user approval.

## Source Pointers

- Qualification evidence: `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v19-20261204b/lots/lot-1/` (`automated-review-report.md`, `automated-review-status.json`, `progress.jsonl`, `request-8.json`, `request-59.json`, `request-81.json`, `upstream-11.sse`, `upstream-22.sse`, `upstream-31.sse`, `upstream-43.sse`, `upstream-45.sse`, `upstream-59.sse`, `upstream-65.sse`, `upstream-79.sse`, `upstream-81.sse`)
- Tool schema and Pi bridge: `convex/integrations/modelInput.ts`, `convex/integrations/piModelAdapter.ts`, `convex/integrations/piMission.ts`, `convex/execution/executionProtocol.ts`, `convex/execution/agentCatalog.ts`, `convex/execution/agentAuthorityCatalog.ts`, `convex/execution/agentDefinition.ts`, `convex/integrations/piInputProfileCatalog.json`
- Framing contracts, provenance, advisories, and response control: `convex/domain/framingContracts.ts`, `convex/domain/framingCore.ts`, `convex/domain/framingProvenance.ts`, `convex/domain/framingCondition.ts`, `convex/domain/framingAdvisories.ts`, `convex/framingAdvisories.ts`, `convex/domain/workbenchContracts.ts`, `convex/domain/workbenchContext.ts`, `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchAgentOperations.ts`, `convex/domain/workbenchResponseControlContracts.ts`, `convex/responseControlCore.ts`, `convex/schema.ts`
- Framing skills and packaging: `agent-skills/workbench-framing/SKILL.md`, `agent-skills/workbench-framing/references/event-chronology.md`, `agent-skills/workbench-framing/examples/worked-cases.md`, `scripts/sync-agent-skills.ts`, `convex/integrations/agentSkillPackages.json`
- Automated reviewer runner and campaign accounting: `scripts/evaluations/workbench-browser/campaign-review.ts`, `scripts/evaluations/workbench-browser/campaign.ts`, `scripts/evaluations/workbench-browser/journal.ts`, `convex/qualificationCampaigns.ts`, `convex/qualificationCampaignPolicy.ts`
- Prior correction batch: `.agents/artifacts/framing-v16-qualification-corrections/01-request-qualification-corrections.md`, `.agents/artifacts/framing-v16-qualification-corrections/04-tdd-qualification-corrections.md`, `.agents/artifacts/framing-v16-qualification-corrections/05-structure-outline-qualification-corrections.md`
