---
type: request
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b5752a39c5d7f975c9c956146954e070115b1bbd"
---

# Original Request: Framing Attribution and Conditional Containment (CCC Balanced)

Investigate and design a fix for the verified framing attribution and conditional-containment defect observed in the `ccc-balanced` qualification scenario, using a design discussion after research.

In the failed November 26, 2026 qualification lot, an analyst asked on November 18, 2026 whether insurers can bypass CCC during estimate review "after the latest announcement" without naming an announcement. Workbench read a July 30, 2024 *Intelligent Reinspection* press release, noticed newer search leads, and saved a provisional program that attributed the July 2024 product hypothesis to the analyst via the verbatim excerpt `"the latest announcement"`. Only `q2` was made conditional; `q1` and `q3` (and their rationales) continued to assume the July 2024 product identity and unsupported economic effects.

## Desired Outcome

- Ensure search-derived event hypotheses cannot be attributed to the analyst via a generic substring excerpt when the analyst did not identify that event, and instead require a public documentary basis (`kind: "public"` with adopted passage references).
- Ensure conditional containment covers every question and rationale that depends on an unresolved event hypothesis, not only a single enumerated condition entry.
- Align the framing provenance contract, Workbench agent instructions/skill, completion/response controls (if applicable), and regression/qualification checks without introducing brittle lexical heuristics or another prompt-only paid tuning loop.
- Inspect saved event basis, all question texts and rationales, and the published reply together in regression coverage.

## Source Pointers

- Qualification evidence:
  - `/home/abdwhb/.cache/workbench-evaluations/sources-efficiency-ce843ce-20261125-ready/qualification-conclusion.md`
  - `docs/verification/2026-11-19-framing-harness-requalification.md`
  - `docs/verification/2026-11-20-framing-v9-live-qualification.md`
- Framing provenance, contracts, and persistence:
  - `convex/domain/framingProvenance.ts`
  - `convex/domain/framingContracts.ts`
  - `convex/domain/framingCore.ts`
  - `convex/framing.ts`
  - `convex/framingCitationPolicy.ts`
  - `convex/framingCitationPolicyCore.ts`
- Workbench agent, instructions, completion admission, and response control:
  - `convex/domain/workbenchAgent.ts`
  - `convex/domain/workbenchAgentOperations.ts`
  - `convex/domain/workbenchInstructions.ts`
  - `convex/domain/workbenchCompletionAdmission.ts`
  - `convex/domain/workbenchOperationResults.ts`
  - `convex/responseControl.ts`
  - `convex/responseControlCore.ts`
  - `convex/domain/workbenchResponseControlContracts.ts`
- Framing runtime skill and documentary method:
  - `agent-skills/workbench-framing/SKILL.md`
  - `agent-skills/workbench-framing/examples/worked-cases.md`
  - `agent-skills/references/documentary-method.md`
- Evaluation scenarios, fixtures, and tests:
  - `scripts/evaluations/workbench-browser/scenarios.ts`
  - `scripts/evaluations/workbench-browser/campaign-review.ts`
  - `scripts/evaluations/workbench-browser/fixtures/directed-framing-20261118/`
  - `src/__tests__/convex/execution/framing-citation-policy.test.ts`
  - `src/__tests__/convex/execution/workbench-framing-completion.test.ts`
  - `src/__tests__/convex/execution/workbench-framing-projection.test.ts`
  - `src/__tests__/convex/execution/workbench-framing-receipts.test.ts`
  - `src/__tests__/convex/execution/response-control-retained-framing.test.ts`
  - `src/__tests__/convex/research-runs/framing.test.ts`
- Product and technical references:
  - `PRODUCT.md`
  - `context/TECH.md`
  - `docs/ROADMAP.md`
