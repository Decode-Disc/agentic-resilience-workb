---
type: research-questions
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b5752a39c5d7f975c9c956146954e070115b1bbd"
flow: design-discussion
---

# Research Questions: Framing Attribution and Conditional Containment

## Key Context Pointers

- Qualification evidence: `/home/abdwhb/.cache/workbench-evaluations/sources-efficiency-ce843ce-20261125-ready/qualification-conclusion.md`, `docs/verification/2026-11-19-framing-harness-requalification.md`, `docs/verification/2026-11-20-framing-v9-live-qualification.md`
- Framing provenance and persistence: `convex/domain/framingProvenance.ts`, `convex/domain/framingContracts.ts`, `convex/domain/framingCore.ts`, `convex/framing.ts`, `convex/framingCitationPolicy.ts`, `convex/framingCitationPolicyCore.ts`
- Workbench agent, completion, and response control: `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchAgentOperations.ts`, `convex/domain/workbenchInstructions.ts`, `convex/domain/workbenchCompletionAdmission.ts`, `convex/domain/workbenchOperationResults.ts`, `convex/responseControl.ts`, `convex/responseControlCore.ts`, `convex/domain/workbenchResponseControlContracts.ts`
- Framing runtime method: `agent-skills/workbench-framing/SKILL.md`, `agent-skills/workbench-framing/examples/worked-cases.md`, `agent-skills/references/documentary-method.md`
- Evaluation and tests: `scripts/evaluations/workbench-browser/scenarios.ts`, `scripts/evaluations/workbench-browser/campaign-review.ts`, `scripts/evaluations/workbench-browser/fixtures/directed-framing-20261118/`, `src/__tests__/convex/execution/framing-citation-policy.test.ts`, `src/__tests__/convex/execution/workbench-framing-completion.test.ts`, `src/__tests__/convex/execution/workbench-framing-projection.test.ts`, `src/__tests__/convex/execution/workbench-framing-receipts.test.ts`, `src/__tests__/convex/execution/response-control-retained-framing.test.ts`, `src/__tests__/convex/research-runs/framing.test.ts`

## Questions

1. **Current `eventBasis` and `conditions` schema and validation**: In `convex/domain/framingContracts.ts`, `convex/domain/framingProvenance.ts`, and `convex/framing.ts`, what shapes are accepted for `eventBasis` (`kind: "open"`, `kind: "public"`, `kind: "analyst"`) and `conditions`, how does `prepareProvisionalFraming` validate `analyst` excerpts versus `public` documentary references, and how does it rewrite question text (`If <hypothesis>, …`) and preserve or strip inherited conditions?
2. **Exact failure trace in `ccc-balanced`**: In `/home/abdwhb/.cache/workbench-evaluations/sources-efficiency-ce843ce-20261125-ready/` (including `qualification-conclusion.md`, `lots/lot-1/automated-review-result.json`, and the saved framing/request captures), what exact inputs, search observations, rejected draft, refusal feedback, accepted second write, question texts/rationales, and final reply occurred during the `ccc-balanced` run?
3. **Workbench v13 tool schema, instructions, and skill delivery**: Across `convex/domain/workbenchAgent.ts`, `convex/domain/workbenchAgentOperations.ts`, `convex/domain/workbenchInstructions.ts`, `convex/domain/workbenchOperationResults.ts`, and `agent-skills/workbench-framing/` (`SKILL.md`, `examples/worked-cases.md`, `documentary-method.md`), how are framing tool arguments, refusal feedback, saved citation outcomes, and framing method guidance currently structured and delivered to Workbench 13?
4. **Completion admission and advisory response control**: In `convex/domain/workbenchCompletionAdmission.ts`, `convex/responseControl.ts`, `convex/responseControlCore.ts`, and `convex/domain/workbenchResponseControlContracts.ts`, what checks currently run before or during Workbench turn completion, what does the advisory response controller inspect on retained framing today, and why is it off by default?
5. **Version pinning and backward compatibility**: How are Workbench agent definitions (`v4` through `v13`) and `framingRevisions` (`eventBasis`, `conditions`, `framingBasisAfterEdit`, UI/reader projections in `convex/framing.ts` and `src/lib/presentation/workbench.ts`) versioned so that changing the framing contract or adding a control preserves replay and reading of historical revisions?
6. **Existing regression and qualification coverage**: In `scripts/evaluations/workbench-browser/scenarios.ts`, `campaign-review.ts`, `fixtures/directed-framing-20261118/`, and `src/__tests__/convex/execution/` (`workbench-framing-*.test.ts`, `framing-citation-policy.test.ts`, `response-control-retained-framing.test.ts`), what assertions currently check `ccc-balanced` and framing provenance, what does the frozen replay fixture expose (including candidate date metadata), and what gaps leave attribution and multi-question conditionality unchecked?
