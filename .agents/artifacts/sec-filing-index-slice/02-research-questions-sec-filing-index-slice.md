---
type: research-questions
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: "1458b90f0b16db7a2d1647cf99042063e32171ab"
flow: tdd
---

# Research Questions: SEC filing index slice

## Key Context Pointers

- Earlier design (references dated 2026-12-03): `.agents/artifacts/framing-v16-qualification-corrections/04-tdd-qualification-corrections.md`, section "Deferred: SEC filing index slice" and section "Scope".
- Later batches that may have moved this code: `.agents/artifacts/framing-v19-qualification-corrections/`, `.agents/artifacts/workbench-model-contracts-and-transport/11-approved-scope-reconciliation.md`.
- Code: `convex/sourceCaptureActions.ts` (`readPinnedPublisher`, line ~1081), `convex/workbenchPublicContextActions.ts`, `convex/sourceActions.ts` (`observeDispatch`), `convex/providerCalls.ts` (`reserveSecRateLimit`, `framing_context_read` checks), `convex/companyResolution.ts` (`preflightCompanyWithResolver`, `revalidateRun`), `convex/integrations/sec.ts` (`createSecCompanyResolver`, `parseEvidenceSnapshot`, `secFilingPublicationTime`), `convex/evidenceActions.ts`, `convex/sources/preparationSec.ts`, `convex/resourcePolicy.ts`.
- Tests: `src/__tests__/convex/sources/pinned-https-request.test.ts`, `src/__tests__/convex/execution/workbench-framing-receipts.test.ts`, `src/__tests__/setup/framing-publisher.ts`, `src/__tests__/live/sec*.contract.test.ts`.
- Convex rules: `convex/_generated/ai/guidelines.md`.

## Questions

1. Where is the SEC company submissions file (`data.sec.gov/submissions/CIK….json`) downloaded today, and by which transport? For each caller (`companyResolution.ts` preflight and `revalidateRun`, `evidenceActions.ts`, `sources/preparationSec.ts`, the framing SEC read in `sourceCaptureActions.ts` or `workbenchPublicContextActions.ts`), what does it keep from the response, which provider operation and receipt key does it record, and which runtime (`"use node"` or default) does its module use?

2. How does `readPinnedPublisher` (`convex/sourceCaptureActions.ts`) work end to end: authority check before DNS, address validation and pinning, redirect handling, request headers including the SEC user-agent, body byte bound, abort signal scope, rate-limit reservation, and `observeDispatch` outcomes? Which tests (for example `pinned-https-request.test.ts`) already characterize these behaviors, and which are not covered? How does `createSecCompanyResolver` (`convex/integrations/sec.ts`) differ on the same points (redirects, timeout, body size, retries with `MAX_SEC_ATTEMPTS`, user-agent)?

3. How does `convex/providerCalls.ts` admit and settle a provider call: how are checks selected by operation name, how are the receipt key and input hash formed and enforced, and which identity fields (visitor, run and generation, framing request, generation and lease, `qualificationContextId`) each existing operation carries at admission and at settlement? What do `providerReceiptValidators.ts` and `qualificationUsage.ts` require of a new operation?

4. How do company preflight and research-start revalidation authorize SEC work today? Trace `preflightCompanyWithResolver` and its public entry (how the visitor is derived, how paid work is authorized, what is persisted, expiry and website enrichment) and `revalidateRun` (run and generation checks before and after the fetch, the simulation branch, and the returned `secFilingCount` and `filings`). At what point in the dossier lifecycle does each run relative to framing reads?

5. How does a framing SEC read obtain the filing date today: how is the accession normalized, how does `secFilingPublicationTime` parse `filings.recent`, what happens when the accession is absent, how are `filings.files` annexes represented in the parsed snapshot, and how are the date's provenance and the `unknown` state recorded? What do the response shapes of a recent file and an annex file look like in fixtures?

6. What Convex limits and existing mechanisms bear on staging and writing large parsed results: document size and array limits and other constants in `convex/resourcePolicy.ts`, transaction limits mirrored by `convex-test`, current uses of `ctx.storage` and `ctx.scheduler.runAfter` (for example `evidenceArtifacts.ts`, `dossierPurge.ts`), and how existing batched or scheduled chains bind their work to a receipt or record and handle failure?

7. How does the framing read handle deadlines, cancellation, stale generations and rate limits today: which typed outcomes (such as `sec_rate_limit`) exist, how is "one attempt" counted, and how does each outcome reach the model and the persisted state?
