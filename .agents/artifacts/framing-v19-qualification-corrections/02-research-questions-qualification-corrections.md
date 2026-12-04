---
type: research-questions
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b197014f2d570c6636c597baf1f8a93bdfb98ad0"
flow: tdd
---

# Research Questions: Framing v19 Qualification Corrections

## Key Context Pointers

- Qualification evidence: `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v19-20261204b/lots/lot-1/` (`automated-review-report.md`, `automated-review-status.json`, `progress.jsonl`, `request-8.json`, `request-59.json`, `request-81.json`)
- Tool schema and Pi bridge: `convex/integrations/modelInput.ts`, `convex/integrations/piModelAdapter.ts`, `convex/integrations/piMission.ts`, `convex/execution/executionProtocol.ts`, `convex/execution/agentCatalog.ts`, `convex/execution/agentAuthorityCatalog.ts`, `convex/execution/agentDefinition.ts`, `convex/integrations/piInputProfileCatalog.json`
- Framing contracts, provenance, advisories, and response control: `convex/domain/framingContracts.ts`, `convex/domain/framingCore.ts`, `convex/domain/framingProvenance.ts`, `convex/domain/framingCondition.ts`, `convex/domain/framingAdvisories.ts`, `convex/framingAdvisories.ts`, `convex/domain/workbenchContracts.ts`, `convex/domain/workbenchContext.ts`, `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchAgentOperations.ts`, `convex/domain/workbenchResponseControlContracts.ts`, `convex/responseControlCore.ts`, `convex/schema.ts`
- Framing skills and packaging: `agent-skills/workbench-framing/SKILL.md`, `agent-skills/workbench-framing/references/event-chronology.md`, `agent-skills/workbench-framing/examples/worked-cases.md`, `scripts/sync-agent-skills.ts`, `convex/integrations/agentSkillPackages.json`
- Automated reviewer runner and campaign accounting: `scripts/evaluations/workbench-browser/campaign-review.ts`, `scripts/evaluations/workbench-browser/campaign.ts`, `scripts/evaluations/workbench-browser/journal.ts`, `convex/qualificationCampaigns.ts`, `convex/qualificationCampaignPolicy.ts`
- Prior correction batch: `.agents/artifacts/framing-v16-qualification-corrections/04-tdd-qualification-corrections.md`, `.agents/artifacts/framing-v16-qualification-corrections/05-structure-outline-qualification-corrections.md`

## Questions

1. **End-of-turn publication and response control during framing.**
   - How do `reviewWorkbenchReply` in `convex/domain/workbenchAgent.ts`, `readResponseFacts` in `convex/responseControlCore.ts`, `prepareResponseReviewDraft` in `convex/domain/workbenchResponseControlContracts.ts`, and `submit_completion` in `convex/integrations/piMission.ts` inspect or gate a Workbench framing reply today?
   - Why did `responseControl.status` record `"not_checked"` on all nine scenarios in `framing-dated-v19-20261204b` (`published-backend.json`)?
   - Which documentary reads, `DocumentDates`, `unread_competing_leads` advisory records, and timestamps of post-save `acquire_document` or `read_in_context` invocations are readable inside the publication transaction?

2. **Tool schema generation and Pi parameter delivery.**
   - How do `AgentOperationDefinition`, `agentOperationInputSchema` in `convex/integrations/modelInput.ts`, `piToolMetadata` in `convex/integrations/piModelAdapter.ts`, `piMission.ts`, `modelToolSetKey`, and `convex/integrations/piInputProfileCatalog.json` build, hash, validate, and cache tool schemas?
   - How are `zodToConvex` and `zid` from `convex-helpers/server/zod4` already used across `convex/`, and how does `modelInputSchema`'s `z.toJSONSchema` `override` handle `z.ZodCustom` (`zid`) and `.describe()` annotations on object, union, and nested fields?
   - Which runtime checks, schema validators, or profile-calibration tests assume an operation derives its JSON Schema through `convexToZod`?

3. **Framing `eventBasis` contract, storage, receipts, and historical compatibility.**
   - Where is `eventBasis.kind === "open"` constructed, validated, persisted, projected, or queried across `convex/`, `src/`, and tests (including `framingContracts.ts`, `framingCore.ts`, `framingProvenance.ts`, `framingCondition.ts`, `framingAdvisories.ts`, `workbenchContracts.ts`, `workbenchContext.ts`, `workbenchAgentOperations.ts`, `workbenchAgent.ts`, `convex/schema.ts`, and Sources or UI projections)?
   - How do `framingWriteReceipt` and `definitionVersion` pinning keep historical v1–v19 missions, replays, and stored revisions intact when a new Workbench definition version adds a contract shape?

4. **Framing validation and refusal diagnostics.**
   - Which checks in `convex/domain/framingProvenance.ts` and `convex/domain/framingCore.ts` throw `framing_event_basis_invalid` or `framing_question_capacity`, in what fail-fast order, and which throw `executionError("framing_event_basis_invalid")` without `{ path, expected }`?
   - How do `executionError` in `convex/execution/errors.ts` and `modelOperationOutcome` in `convex/execution/agentDefinition.ts` format and render multiple validation issues on one operation refusal?

5. **Framing skill package and worked examples.**
   - What rules and examples currently appear in `agent-skills/workbench-framing/SKILL.md`, `agent-skills/workbench-framing/references/event-chronology.md`, and `agent-skills/workbench-framing/examples/worked-cases.md` for choosing among `public`, `analyst`, and `open`, separating financial context from workflow events, and handling post-advisory `scope` updates?
   - How do `scripts/sync-agent-skills.ts`, `convex/integrations/agentSkillPackages.json`, and `convex/execution/agentCatalog.ts` version, check, and bind a new `research-methods-vN` package alongside existing historical packages?

6. **Automated Pi reviewer transport, error handling, and accounting.**
   - How do `scripts/evaluations/workbench-browser/campaign-review.ts`, `journal.ts`, `campaign.ts`, and `convex/qualificationCampaigns.ts` reserve, dispatch, stream, settle, and recover Pi reviewer attempts?
   - How are `stopReason === "error"`, HTTP 401/429 responses, stream network drops, and `aborted` classified and persisted, and what happens to `attemptKey`, `responsePath(attempt)`, `reservationMicros`, and the Pi session state when an API stream error interrupts a single attempt mid-session?
   - Which unit or integration tests currently cover Pi reviewer stream failures, reservations, and continuation?

7. **Reviewer evidence volume and session length.**
   - What drove the 44 sequential calls and 203,513 prompt tokens in `framing-dated-v19-20261204b` (`progress.jsonl`, `automated-review-mission.json`, and `automated-review-evidence-*`), and what summary or index files does the runner already prepare before launching Pi?
