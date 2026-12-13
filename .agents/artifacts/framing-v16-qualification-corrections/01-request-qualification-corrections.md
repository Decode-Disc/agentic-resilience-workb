---
type: request
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b06efe6743988abf8e6d5c5ffd64382b56ea5ef8"
---

# Original Request: Framing v16 Qualification Corrections

Fix the defects found by the paid qualification `framing-dated-v16-20261203b` (lot 1) and the date-extraction audit of 2026-12-03, cleanly and as one bounded correction batch, before a new qualification mandate. Flow chosen by the user: research → TDD → outline → implement.

## Desired Result

1. **Evaluation relay byte cap.** The qualification relay refuses model requests above `relayRequestMaxBytes` (131,072 bytes) with "Input byte bound". Production has no such cap. It blocked the Adobe scenario. Remove the unsupported cap (model context capacity is the real limit) and audit sibling transports on the same path, per the AGENTS.md resource policy. Add a regression where a request larger than 128 KiB passes.
2. **Document date defects** from the audit (verified findings):
   - High: on a confirmed SEC URL, a search-estimated date suppresses the SEC submissions lookup and is recorded as `sec_field / filingDate`. `sec_field` evidence must come only from the SEC.
   - High: provider boundaries use bare `Date.parse`: `2026-02-30` becomes March 2; a zone-free timestamp depends on the host time zone. Centralize strict calendar and explicit-offset validation in `documentDates.ts`.
   - Medium: equal instants across midnight become a false `conflict` when day-precision evidence is present.
   - Medium: wire datelines are matched anywhere in the text (a quoted older release creates a conflict); common variants (`Sept.`, spaced separators, line break inside `GLOBE NEWSWIRE`) are missed.
   - Medium: a `publishedDate` returned by Exa Contents at acquisition is ignored when search gave none.
   - Each correction gets a regression test.
3. **Non-blocking advisory channel** in the shared execution harness:
   - A successful operation can carry advisories: structured facts only, journaled with the outcome, replay-identical, invisible to the analyst, shown once per distinct fact set.
   - The rule text has a single owner: a separate method file (for example `agent-skills/workbench-framing/references/event-chronology.md`) referenced from `SKILL.md`, packaged by `pnpm agent-skills:sync`, and attached whole to the advisory through the existing `skillResource(binding, path)`. No section parsing, no copy of the rule in code. A test checks the path exists in the bound package.
   - The channel is shared; each trigger stays in the owning agent's domain. Only one trigger now: framing candidate save with an open event, signalling (a) unread leads dated after the latest candidate or undated, and (b) read or dated documents later than the latest candidate that are not candidates.
   - The model keeps the decision; the system never blocks on chronology.

## Settled Decisions

- No blocking chronology check: the system can be wrong where the model is right (relevance, publication vs event date, date quality).
- Do not remove the model's right to call an event "most recent" for now. Revisit only if the next lot shows the advisory being ignored.
- Do not date search leads from their text at discovery: an unknown date stays unknown; the model must read the lead.
- Recency is not generalized to other agents: Sources already orders deterministically; no failure was observed elsewhere.
- Not in this batch: CCC q2 question partition (observe in repeats); replacing existing refusal messages that restate method fragments.
- Any new paid qualification needs a new mandate and explicit approval.

## Source Pointers

- Qualification evidence: `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v16-20261203b/lots/lot-1/` (`automated-review-report.md`, `request-*.json`, `upstream-*.sse`)
- Relay cap: `scripts/evaluations/workbench-browser/relay.mjs:269-276`, `convex/resourcePolicy.ts:468`
- Dates: `convex/domain/documentDates.ts`, `convex/workbenchPublicContextActions.ts:58-90,173`, `convex/workbenchPublicContext.ts:58`, `convex/integrations/exa.ts:17,553`, `convex/integrations/exaSearchClient.ts:27`, `convex/sourceDiscoveryActions.ts:30`, `convex/integrations/sec.ts:379`, `convex/integrations/evidenceNormalization.ts:54`, `convex/sourceCaptureActions.ts:1299`
- Date tests: `src/__tests__/convex/integrations/document-dates.test.ts`, `src/__tests__/convex/integrations/workbench-public-context.test.ts:1523,2185`, `src/__tests__/config/workbench-qualification.test.mjs:674`
- Replay fixture: `scripts/evaluations/workbench-browser/fixtures/framing-dated-20261202/ccc-material.json`, `scripts/evaluations/workbench-browser/protocol.ts:1078`
- Harness: `convex/execution/executionProtocol.ts:504`, `convex/execution/agentDefinition.ts:371` (`modelOperationOutcome`), `convex/execution/operationResults.ts` (`operationSuccess`), `convex/execution/agentSkills.ts` (`skillResource`), `convex/integrations/piMission.ts`, `scripts/sync-agent-skills.ts`, `convex/integrations/agentSkillPackages.json`
- Framing: `convex/domain/framingProvenance.ts` (candidate partition ~line 889-990), `convex/domain/workbenchAgent.ts:1133-1270`, `agent-skills/workbench-framing/SKILL.md:14,22`
- Prior chronology failure: `docs/verification/2026-11-19-framing-harness-requalification.md:28,46-48`
- Rules: `AGENTS.md` (Resource Policy, Centralization, TDD); skills `workbench-harness-development`, `workbench-evaluation`
