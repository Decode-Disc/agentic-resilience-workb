---
type: research-questions
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "b06efe6743988abf8e6d5c5ffd64382b56ea5ef8"
flow: tdd
---

# Research Questions: Framing v16 Qualification Corrections

## Key Context Pointers

- Evidence: `/home/abdwhb/.cache/workbench-evaluations/framing-dated-v16-20261203b/lots/lot-1/`
- Relay: `scripts/evaluations/workbench-browser/relay.mjs`, `convex/resourcePolicy.ts` (`TOOLING_POLICY`)
- Dates: `convex/domain/documentDates.ts`, `convex/workbenchPublicContext.ts`, `convex/workbenchPublicContextActions.ts`, `convex/integrations/exa.ts`, `convex/integrations/exaSearchClient.ts`, `convex/integrations/sec.ts`, `convex/integrations/evidenceNormalization.ts`, `convex/sourceDiscoveryActions.ts`, `convex/sourceCaptureActions.ts`
- Harness: `convex/execution/executionProtocol.ts`, `convex/execution/agentDefinition.ts`, `convex/execution/operationResults.ts`, `convex/execution/agentSkills.ts`, `convex/integrations/piMission.ts`, `scripts/sync-agent-skills.ts`, `convex/integrations/agentSkillPackages.json`
- Framing: `convex/domain/framingProvenance.ts`, `convex/domain/workbenchAgent.ts`, `agent-skills/workbench-framing/SKILL.md`
- Prior record: `docs/verification/2026-11-19-framing-harness-requalification.md`

## Questions

1. **Relay request path.**
   - How does a model request travel from the backend through `relay.mjs` to the provider, and which limits apply at each hop: `relayRequestMaxBytes`, other `TOOLING_POLICY` entries, relay response handling, `campaign-review.ts`, and Convex action payload limits?
   - What does each limit protect, and is any of them backed by a real provider or platform constraint?
   - Which tests cover the relay today?

2. **Date evidence flow.**
   - Trace a document date from each ingress to the stored `DocumentDates` and the numeric `publishedAt` alias. The ingresses are Exa search, Exa Contents, SEC submissions and filings, HTML metadata, and the text dateline.
   - At each step, which function validates calendar and offset, and which origin label (`metadata`, `sec_field`, `dateline`) is assigned?
   - When is the SEC submissions lookup skipped (`framingSecReadInput`)?

3. **Date reconciliation behavior.**
   - In `documentDates.ts`, how do the following work:
     - dateline grammars;
     - the scope of text that is scanned;
     - comparison of day-precision and instant evidence;
     - conflict detection and alias suppression?
   - Which callers share this reconciler: Workbench reads, Sources captures, `savedMaterial.ts`, approved reads? Does any caller pass a trimmed excerpt instead of the full text?
   - What do the existing tests in `document-dates.test.ts` and `workbench-public-context.test.ts` cover?

4. **Operation outcome contract.**
   - How is a successful operation outcome defined, produced (`operationSuccess`), validated (`validateOperationExecutionResult`), journaled, replayed, and rendered to the model (`modelOperationOutcome`, `piMission.ts`)?
   - How do result fingerprints and agent definition versions depend on these validators (see commit `deadc681`)?
   - Is there any existing mechanism that attaches extra information to a successful result? Two places to check:
     - `progressKey` / `progressKeys`;
     - `operationDiagnostic`, which today serves refusals.

5. **Skill packaging and resources.**
   - How does `scripts/sync-agent-skills.ts` build `agentSkillPackages.json`, and how are package versions (`research-methods-vN`), hashes, and per-skill `paths` decided?
   - How does an agent definition bind a package? How do `skillResource` and the `read_skill` operation resolve a reference file?
   - What happens to existing missions bound to older packages when a new package version is added?

6. **Framing candidate save inputs.**
   - When the framing agent saves an open event with candidates (`prepareUncertainFraming` and related code in `framingProvenance.ts`), which data is available in the same transaction?
     - search leads returned in the turn, with `publishedAt` or `null`;
     - which leads were read;
     - adopted readings with their `DocumentDates`;
     - each candidate's references and dates.
   - How are leads and readings linked to the operation, request ids, and documentary references?

7. **Evaluation visibility.**
   - How does the qualification runner and automated reviewer read operation outcomes from evidence (`request-*.json`, `upstream-*.sse`, `evidence-index.json`)?
   - Which checks evaluate `returned-leads-handled` and `recency-claim-supported`, and where are they defined?
