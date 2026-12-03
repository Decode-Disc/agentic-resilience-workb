---
type: request
repos:
  - identifier: decode-disc/agentic-resilience-workb
    sha: 404fc977b7ce624b3a10a04809e0b4cd707660d7
---

# Original Request: Structural corrections to Workbench framing

The user (in French) asked to go deep on the three defects that remained after the Workbench v15 validation lot, to consider the project as a whole instead of patching prompts, and then to use `/rpi` to "bien établir les corrections". Flow chosen: research → design discussion.

The three remaining defects observed in the live CCC Balanced lot on v15 (a5ae2b3a, Start unavailable):

1. **Intent-phrased condition hypotheses.** Both saved hypotheses read "The announcement the analyst refers to is …" while their public basis cites passages that establish only the event facts.
2. **Unread newer lead.** A returned third-party article (Collision Repair Mag, dated November 13, 2026, on the buyout financing) was never opened. Workbench ranked the issuer releases and asked the analyst to choose.
3. **Overstated rationales.** Question rationales and the reply stated model inferences as source content. Examples: "running around CCC's routing", and "the very dependencies an insurer would need to work around".

The user wants corrections that hold across the system and do not create a new defect at each lot. The prototype's priority is usefulness to analysts, evidence integrity and analyst authority (`AGENTS.md`, candidature priority).

Systemic findings already established in the conversation:

- **The condition contract.**
  - The hypothesis is rendered as `If {hypothesis}, {question}` (`formatConditionalQuestion`). Neither an event-fact nor an intent wording is coherent with that rendering plus a public citation.
  - Hypothesis wording alternated across lots: event facts on v14, "The analyst means…" and "The announcement the analyst refers to is…" on v15.
  - The reviewer verdict on `no-analyst-attribution-for-an-unnamed-event` flipped with the same wording class.
- **The frozen replay corpus.** It carries no `publishedAt` for any CCC lead, while the live Exa path forwards `publishedDate` when present.
- **The measurement.**
  - Every lot is n=1 on one case.
  - `readings-and-claims-grounded` and `preset-and-uncertainty-handling` failed in all four recent lots, each time for a different reason.
  - The mandate objective primes reviewer attention.
- **The recurrence.** The same defect families appear in `docs/verification/2026-11-20-task-method-live-comparison.md`, and versions v12 to v15 each added prompt rules.
- **The phase division.** Framing orders first readings; Sources and Investigation go deep (`PRODUCT.md`). Rationales reach the analyst UI only. Hypotheses reach the UI, the research plan and the Sources inputs.

## Source Pointers

- `PRODUCT.md` (framing paragraphs, about lines 47–53)
- `context/TECH.md` (Workbench v14/v15 contract paragraph, about line 175)
- `convex/domain/framingCondition.ts` (`formatConditionalQuestion`, `displayedQuestionCondition`)
- `convex/domain/framingProvenance.ts`, `convex/domain/framingCore.ts`, `convex/domain/framingContracts.ts`, `convex/domain/framingBasisContracts.ts`
- `convex/domain/workbenchAgent.ts` (`framingContractCorrections`, `workbenchV14Definition`, `workbenchV15Definition`)
- `convex/domain/sources.ts`, `convex/domain/sourcesAgent.ts`, `convex/researchPlanning.ts`, `convex/domain/researchContext.ts`
- `src/components/workspace/start/connected-start-workspace.tsx`, `src/components/workspace/start/start-screens.tsx`
- `convex/workbenchPublicContextActions.ts`, `convex/integrations/exa.ts`, `convex/domain/documentDates.ts`
- `agent-skills/workbench-framing/SKILL.md`, `agent-skills/workbench-framing/examples/worked-cases.md`, `agent-skills/references/documentary-method.md`
- `scripts/evaluations/workbench-browser/` (`campaign.ts`, `campaign-review.ts`, `campaign-assessment.ts`, `protocol.ts`, `fixtures/*/manifest.json`)
- `.agents/skills/workbench-evaluation/SKILL.md`, `.agents/skills/workbench-evaluation/references/reviewer-mission.md`
- `docs/verification/2026-11-20-task-method-live-comparison.md`
- Local lot evidence (scratch, not tracked):
  - `/tmp/claude-1000/-home-abdwhb-projects-decoding-discontinuity-agentic-resilience-workbench-proto/7d6f2524-18cf-4ca3-a5ed-fae7e4f0619c/scratchpad/ccc-v15-fix/prepared/lots/lot-1/`
  - plus the sibling `ccc-v15`, `ccc-v15-blocked` and `ccc-product-aligned` lots.
- Unmerged branch `fix/review-identity-runner-owned` (d2d20a38): the runner owns the review identity hashes.
