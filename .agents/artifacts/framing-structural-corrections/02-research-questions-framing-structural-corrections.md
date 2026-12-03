---
type: research-questions
repos:
  - identifier: decode-disc/agentic-resilience-workb
    sha: 404fc977b7ce624b3a10a04809e0b4cd707660d7
flow: design-discussion
---

# Research Questions: Workbench framing conditions, lead dates and qualification measurement

## Key Context Pointers

- `PRODUCT.md` (framing, about lines 47–53); `context/TECH.md` (Workbench v14/v15 contract, about line 175)
- `convex/domain/framingCondition.ts`, `convex/domain/framingProvenance.ts`, `convex/domain/framingCore.ts`, `convex/domain/framingContracts.ts`, `convex/domain/framingBasisContracts.ts`
- `convex/domain/workbenchAgent.ts`, `convex/execution/agentCatalog.ts`, `convex/execution/agentAuthorityCatalog.ts`
- `convex/domain/sources.ts`, `convex/domain/sourcesAgent.ts`, `convex/researchPlanning.ts`, `convex/domain/researchContext.ts`
- `src/components/workspace/start/connected-start-workspace.tsx`, `src/components/workspace/start/start-screens.tsx`
- `convex/workbenchPublicContextActions.ts`, `convex/integrations/exa.ts`, `convex/domain/documentDates.ts`, `convex/qualificationSourceReplay.ts`
- `agent-skills/workbench-framing/`, `agent-skills/references/documentary-method.md`
- `scripts/evaluations/workbench-browser/` (`campaign.ts`, `campaign-review.ts`, `campaign-assessment.ts`, `protocol.ts`, `fixtures/`)
- `.agents/skills/workbench-evaluation/`; `docs/verification/2026-11-20-task-method-live-comparison.md`
- Local lot evidence: `/tmp/claude-1000/-home-abdwhb-projects-decoding-discontinuity-agentic-resilience-workbench-proto/7d6f2524-18cf-4ca3-a5ed-fae7e4f0619c/scratchpad/ccc-*/prepared/lots/lot-1/` (`request-N.json`, `upstream-N.sse`, `automated-review-report.md`)

## Questions

1. **The condition lifecycle.** How does a framing condition (`hypothesis` plus `public` or `analyst` basis) flow end to end today?
   - the `adjust_framing` tool schema and its write-boundary validation;
   - its storage in `framingRevisions.eventBasis`;
   - every consumer: `formatConditionalQuestion`, `displayedQuestionCondition`, the research-plan prompt, the Sources initial needs and Sources model projection, the Start read surface and the program card UI.

   For each consumer, what does it display or send, and does it show the citations next to the hypothesis? What do `PRODUCT.md` and `context/TECH.md` say a condition represents?

2. **What a condition holds.** Which propositions does a condition carry today? Distinguish:
   - the identity and facts of a candidate event;
   - which interpretation the analyst intended;
   - the branch of inquiry to pursue.

   How do the historical revision formats (v5–v13 prefixed `If …` text, v14 grouped conditions) and their compatibility paths constrain what a condition can hold? What hypothesis wordings were actually saved across the retained lots, and how were they rendered?

3. **The version mechanics.** How are agent-definition versions, immutable skill packages, Pi input profiles and pinned conversations tied together? Concretely:
   - What must change, and what stays readable or resumable, when a write-tool schema or a stored framing shape changes? See the v13 retirement and the v14/v15 additions.
   - Which tests guard each of these steps?

4. **Dates on search leads.**
   - How are dates handled from the search provider to the model: Exa `publishedDate`, `publicSearchOutcome`, the replay documents, `qualificationSourceReplay.ts` and `documentDates.ts`?
   - Which fixtures record `publishedAt` and with what provenance? How are frozen framing corpora built and hashed, and what makes a fixture immutable?
   - What does the model see for a lead with and without a known date, at search time and after acquisition?

5. **Rationales.** What contract governs question rationales?
   - their schema, any validation, the instructions and skill text that shape them;
   - where they are displayed, edited or forwarded: the UI, Sources, the research plan.

   Which instructions currently ask Workbench to separate a source statement from its own interpretation, and where do those instructions reach the model (always-on instructions, method, skill)?

6. **The measurement instrument.** How is a qualification lot judged today?
   - how battery checks are declared and transmitted to the reviewer;
   - how the mandate objective is presented to the reviewer;
   - how verdicts are aggregated per lot and per campaign;
   - what `maximumLots` and `repetitionsPerCandidate` allow.

   Which batteries and cases exist, and which have been run against which Workbench versions? For the recent CCC lots (`ccc-product-aligned`, `ccc-v15`, `ccc-v15-blocked`, `ccc-v15-fix`), which checks failed and with what stated reasons?

7. **Recurrence and earlier decisions.**
   - Which verification reports, ADRs, notes or earlier RPI artifacts address condition attribution, recency ranking and grounding of framing claims, for example `.agents/artifacts/framing-attribution-and-conditionality` and `.agents/artifacts/framing-contract-corrections`?
   - What did they decide or defer, and which of those decisions are reflected in the current code?
