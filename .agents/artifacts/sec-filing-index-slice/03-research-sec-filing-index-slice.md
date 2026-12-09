---
date: 2026-12-08T14:03:13+01:00
repos:
  - identifier: "agentic-resilience-workbench-proto"
    sha: "1458b90f0b16db7a2d1647cf99042063e32171ab"
topic: "SEC submissions retrieval, pinned transport, provider receipts and staging limits"
type: research
tags: [research, sec, provider-calls, transport, framing, company-resolution, convex-limits]
status: complete
flow: tdd
---

# Research: SEC filing facts in the current system

## Research Question

1. Where is the SEC submissions file downloaded, by which transport and runtime, and what does each caller keep and record?
2. How does `readPinnedPublisher` work end to end, how is it tested, and how does `createSecCompanyResolver` differ?
3. How does `providerCalls` admit and settle a call, and what does a new operation need?
4. How do preflight and `revalidateRun` authorize SEC work, and when do they run relative to framing?
5. How does a framing SEC read obtain the filing date, and how are annexes represented?
6. Which Convex limits and existing mechanisms bear on staging and writing large parsed results?
7. How does the framing read handle deadlines, cancellation, stale generations and rate limits?

## Research Methodology

This document describes the current system using facts from code, tests, and available documentation. Tests were read, not run. Open questions identify behavior that remains to be traced or understood.

## Summary

Five callers download `data.sec.gov/submissions/CIK….json`, through two transports. The framing read uses `readPinnedPublisher` (`"use node"`, pinned address, refused SEC redirects, 16 MiB bound) and records a `framing_context_read` receipt with `stepKey: "sec_submissions"` before **every** SEC filing read; nothing is cached. The other four callers use `createSecCompanyResolver`: preflight and `revalidateRun` inject plain `globalThis.fetch` from a module that has no `"use node"`, `evidenceActions` does the same from a Node module, and Sources preparation injects a pinned `fetch` adapter (`sources/preparationSec.ts`), which already shows a way to give the resolver a protected transport without replacing it.

`parseEvidenceSnapshot` reads only `filings.recent`. It ignores `filings.files`, so no code knows about annexes today. A filing absent from `recent` yields `filing: unknown` with a succeeded `sec_submissions` receipt. External sources show that an annex is a flat columnar file without company metadata or CIK, so it needs its own parse path and cannot prove its CIK from the body.

`providerCalls.recordAttempt` selects its checks by operation name and by `service`/`stepKey`. Framing SEC steps already have strict identity rules (operation key `workbench:<requestId>:<stepKey>`, input hash from `framingSecReadInput`, attempt 1, Pi lease) and are exempt from the readings allowance when the run uses `framingSecReads: "within_mission"`. Resolver-based callers carry their identity through `operationScope` in the operation key (`preflight:<authUserId>:<cik>:<Date.now()>`, `run:<runId>:workflow:2:generation:<g>:revalidate`). Receipts store no response body or hash.

A Convex document is limited to 1 MiB (`CONVEX_MAX_DOCUMENT_BYTES`) while an approved SEC body may reach 16 MiB (`MAX_APPROVED_SOURCE_BYTES`). The execution layer already owns a hash-verified, byte-bounded fragment store (`retainedTexts` and `retainedTextFragments`, `convex/execution/retainedText.ts`), and `dossierPurge.ts:654` shows an action that loops over batch mutations.

## Detailed Findings

### 1. Five callers fetch the submissions file; only the framing read and Sources preparation pin the address

| Caller | Module runtime | Transport | Operation, step and key | Keeps |
| --- | --- | --- | --- | --- |
| Company preflight, `companyResolution.ts:429` `preflight` → `preflightCompanyWithResolver:112` → `resolver.revalidate` | default (no `"use node"`) | `createSecCompanyResolver` + `globalThis.fetch` (`:335`) | `revalidate_company`, key `preflight:<authUserId>:<cik>:<ms>:revalidate_company:<url>` | company identity only |
| Research start, `companyResolution.ts:1040` `revalidateRun` | default | resolver + `globalThis.fetch` (`:1098`) | `revalidate_company`, run, generation, `stepKey: "check_public_evidence"` | `secFilingCount`, `filings` returned |
| Evidence extraction, `evidenceActions.ts:446` | `"use node"` | resolver + `globalThis.fetch` | `revalidate_company` or `retrieve_filing_html`, run, source, generation | primary document lookup |
| Sources preparation, `sources/preparationSec.ts:17` (used by `sourcePreparationActions.ts:167`, `sourceCaptureActions.ts:366`) | `"use node"` | resolver + **pinned fetch adapter** | preparation-scoped keys | selected filings |
| Framing SEC read, `sourceCaptureActions.ts:1202` | `"use node"` | `readPinnedPublisher` | `framing_context_read`, `stepKey: "sec_submissions"`, key `workbench:<requestId>:sec_submissions` | one filing date |

`revalidateRun` feeds `researchWorkflow.ts:97`, which uses the result for availability before Sources discovery.

```mermaid
sequenceDiagram
    participant P as preflight (visitor)
    participant L as researchLaunch
    participant F as framing mission
    participant W as researchWorkflow
    P->>SEC: submissions (resolver, fetch)
    P->>DB: persistPreflight
    L->>DB: create run, lifecycle "framing", framingSecReads "within_mission" (:147,:156)
    loop each SEC filing read
        F->>SEC: submissions (pinned) then filing (pinned)
    end
    W->>SEC: revalidateRun submissions (resolver, fetch)
```

Preflight runs before the dossier exists, framing reads run in `framing`, and `revalidateRun` runs only at research start.

#### Testing Patterns

- `src/__tests__/convex/company-resolution/company-preflight.test.ts`: preflight through `convex-test`, authenticated and anonymous sessions, website enrichment.
- `src/__tests__/convex/research-runs/research-launch.test.ts:595,656`: `revalidateRun` through `t.action`.
- `src/__tests__/convex/integrations/sec-adapter.test.ts`: resolver unit tests with injected `fetch` (ranking, cache, retries, abort, User-Agent, 16 MiB HTML bound, streaming bound, listener cleanup).
- `src/__tests__/live/sec*.contract.test.ts`: live contracts, outside default suites.

### 2. `readPinnedPublisher` checks authority three times per hop and refuses SEC redirects; the resolver does neither

`readPinnedPublisher` (`sourceCaptureActions.ts:1081-1178`) loops over at most `MAX_REDIRECTS` (5) hops:

```text
for each hop
  forExecution(requestId, expectedGeneration)      # authority before DNS
  validatePublicSourceUrl(current)  raced with signal
  forExecution again; signal.throwIfAborted
  if confirmedSec
    reserveSecRateLimit → retryAfter ? throw sec_rate_limit (no wait)
    forExecution again; signal.throwIfAborted
  requestPinnedPublicSource(canonicalUrl, address[0],
      { signal, observeDispatch, maxBytes: 16 MiB,
        headers (SEC only): Accept json?, User-Agent SEC_USER_AGENT || fallback })
  429 (SEC)          → sec_rate_limit
  3xx  SEC           → sec_filing_identity_changed
  3xx  other         → follow Location
  !ok or wrong media → source_read_unavailable
  return { url, text, mediaType }
```

`requestPinnedPublicSource` (`sourceActions.ts:425-600`, `"use node"`) performs one HTTPS GET to the pinned address with Host and SNI preserved, verifies the connected address, forces `Accept-Encoding: identity`, returns 429 headers without waiting for the body, rejects compressed bodies, enforces a declared and streamed byte bound (`response_too_large`), applies its own timer (default `MANUAL_SOURCE_METADATA_TIMEOUT_MS`, not overridden by `readPinnedPublisher`), and aborts request and response on the signal. It reports `observeDispatch("unknown")` before the request and `"response_received"` on headers.

`createSecCompanyResolver.requestJson` (`integrations/sec.ts:409-528`) differs:

| Point | Pinned framing read | Resolver `requestJson` |
| --- | --- | --- |
| Address | validated and pinned | whatever the injected `fetch` does |
| Redirects | refused for SEC | followed by `globalThis.fetch`; refused in effect by the preparation adapter (3xx is `!ok`) |
| Timeout | caller signal over the whole read | `setTimeout` cleared once headers arrive (`:438-452`) |
| Body | bounded 16 MiB | `response.json()` unbounded |
| Rate limit | one reservation, typed `sec_rate_limit`, no wait | `reserveRequest` waits `retryAfter` (preflight, revalidation) or nothing (evidence) |
| Retries | one attempt | up to `MAX_SEC_ATTEMPTS` (2), new receipt per attempt |
| `observeDispatch` | yes | no; dispatch outcome inferred from `responseStatus` |
| User-Agent | `SEC_USER_AGENT` or fallback | preflight and revalidation throw when `SEC_USER_AGENT` is unset; evidence and preparation fall back |

`retrieveDocumentHtml` (`sec.ts:530-740`) bounds the HTML body (declared, buffered, streamed, decoded) but still uses the injected `fetch`.

#### Testing Patterns

- `src/__tests__/convex/sources/pinned-https-request.test.ts`: real `requestPinnedPublicSource` with `node:https.request` mocked (no real socket; corrected 2026-12-08): provider identification header and cancellation (`:121`), trickle cannot postpone deadline (`:143`), 429 returned while the body never ends (`:226`).
- Framing tests mock the whole `requestPinnedPublicSource` module through `src/__tests__/setup/framing-publisher.ts` (`simulatePublisher`, `simulateSec`), so `readPinnedPublisher` logic runs for real but the socket layer does not. Users: `workbench-public-context.test.ts`, `workbench-documentary-continuity.test.ts`, `qualification-v2.test.ts`.
- No test was found that characterizes the exact request headers sent by `readPinnedPublisher`, or abort during body consumption through `readPinnedPublisher`.

### 3. `recordAttempt` selects identity checks by operation name, service and step

`providerCalls.ts:479` `recordAttempt` is the single admission and settlement mutation. For framing SEC steps:

```text
framingLookup   = operation in {framing_context_search, framing_context_read}
framingSecStep  = framing_context_read && service "sec" && stepKey in {sec_submissions, sec_filing}
admission (status "started")
  require operationRequestId, missionId, generation, attempt 1, no preparation/source/invocation
  operationKey == workbench:<requestId>:<stepKey>; inputHash is 64 hex          (:541-560)
  requirePublicContextRequest → request kind must match operation, mission/run/corpus/version match,
    service must be "sec" when the reference is confirmedSec                    (:561-596)
  inputHash == framingProviderInputHash(framingSecReadInput(reference, stepKey)) (:633-646)
  requirePiDispatchLease (not for acquire_document)                              (:647-655)
  browser_test runs: qualification checks                                        (:657-725)
  idempotency by operationKey; same key with another inputHash → conflict        (:1003-1022)
  allowance: skipped for SEC steps when secWithinMission                         (:1025-1053)
settlement (status succeeded/failed)
  same key lookup; framing calls must match mission, request, inputHash, corpus,
  generation, workflowVersion                                                    (:1347-1360)
```

Non-framing SEC calls (`revalidate_company`, `retrieve_filing_html`) pass the generic path: when `runId` is set and no `missionId`, the run must be `running` at the same generation (`:900-925`). Preflight calls carry no run, so no execution check applies beyond the action's own `authorizeProvider` gate. In `browser_test` qualification runs, SEC receipts are allowed only for `revalidate_company`, `resolve_company` and `retrieve_filing_html` (`:705-712`).

`providerCallsTable` (`execution/providerReceiptValidators.ts:15`) has no visitor or user field; `operation` is a free string; index `by_operation_key`. `qualificationCategory` (`qualificationUsage.ts:51`) maps any unknown operation to `technical`; `framing_context_read` counts as `acquisition`.

#### Testing Patterns

- `src/__tests__/convex/integrations/provider-calls.test.ts:1358-1382`: framing SEC step identity.
- `src/__tests__/convex/integrations/workbench-public-context.test.ts:63-250`: receipt shape for `sec_submissions` and `sec_filing`, rate limit with one receipt.
- `src/__tests__/convex/execution/workbench-framing-receipts.test.ts:927`: receipts with a stubbed submissions response.

### 4. Preflight authorizes by authenticated user; `revalidateRun` by run generation before and after the fetch

- `preflight` (`companyResolution.ts:429-458`): `getAuthUserId` (rejects unauthenticated), `runWorkspace.authorizeProvider` (`paid_work_disabled`), resolver with scope `preflight:<authUserId>:<cik>:<Date.now()>`, CIK format check and identity equality (`:125-133`), best-effort website enrichment, `persistPreflight` with `COMPANY_PREFLIGHT_TTL_MS` expiry. The timestamp in the scope makes each preflight call a distinct receipt key.
- `revalidateRun` (`:1040-1150`): reads the run company and generation, runs the simulation branch first (returns `secFilingCount: 0`, `filings: []` after `verifyRevalidation`), otherwise fetches through the resolver with run-scoped receipts and calls `verifyRevalidation` after the fetch; a mismatch fails the run with `company_identity_mismatch`.

### 5. The framing read takes the date from `filings.recent` only; annexes are unknown to the parser

```text
acquireWorkbenchSuppliedReference (sourceCaptureActions.ts:1182)
  filingInput  = framingSecReadInput(ref, "sec_filing")        # {cik, accession, url}
  submissions  = framingSecReadInput(ref, "sec_submissions")   # url = secSubmissionsUrl(cik)
  observe(framing_context_read, step sec_submissions):
      readPinnedPublisher(json) → secFilingPublicationTime(JSON.parse(text), identity)
  observed + date → dateEvidence {kind filing, day, origin sec_field "filingDate"}
  unavailable with a "soft" code → continue without date
  unavailable otherwise (sec_rate_limit, execution_deadline, budget…) → return it
  observe(framing_context_read, step sec_filing): read and normalize the filing
```

- Accession identity comes from the URL: `secArchiveFiling` (`domain/framingUrls.ts:37`) accepts `www.sec.gov/Archives/edgar/data/<cik>/<18 digits>/<doc>.htm|html|txt`; `confirmedFramingFiling` (`domain/documentaryAccess.ts:348`) requires the run company CIK.
- `secFilingPublicationTime` (`integrations/sec.ts:380`) parses with `parseEvidenceSnapshot`, compares the root CIK, matches `accessionNumber.replaceAll("-", "")` against the 18-digit accession, and accepts only day precision.
- `parseEvidenceSnapshot` (`:318-372`) reads only `filings.recent` columns (`accessionNumber`, `form`, `filingDate`, `primaryDocument`); `filings.files` is never read.
- Fixtures: `framing-publisher.ts` `simulateSec` (two recent rows, no `files`); `workbench-public-context.test.ts:205-218` (empty `recent`). No annex fixture exists.

#### SEC annex format (external sources, checked 2026-12-08)

The SEC's own page ([EDGAR APIs](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)) states that `filings.recent` holds at least one year of filings or 1,000 filings, whichever is more, and that `files` lists additional JSON files with the date range each covers. It does not publish field names. Three independent sources that inspected live responses agree on the shape ([Gow, 2026-02-02](https://iangow.github.io/notes/published/sec_submissions.html); [EDGARScout](https://edgarscout.com/edgar-api/); [analyst-kit, verified June 2026](https://github.com/mohitjandwani/analyst-kit/blob/main/skills/sec-filings/references/sec-edgar-direct-http.md)):

```json
"files": [{ "name": "CIK0000320193-submissions-001.json",
            "filingCount": 1236, "filingFrom": "1994-01-26", "filingTo": "2015-05-27" }]
```

- An annex is fetched at `https://data.sec.gov/submissions/<name>`.
- `filingFrom` and `filingTo` are `YYYY-MM-DD` strings (inclusive range).
- **An annex is a flat columnar object**: the same arrays as `filings.recent` (`accessionNumber`, `filingDate`, `form`, `primaryDocument`, …) at the top level, with no `filings`/`recent` wrapper and **no `cik` or company metadata**. `parseEvidenceSnapshot` cannot parse it as is, and an annex response carries no root CIK to compare; the CIK appears only in the file name.
- Because `filings.recent` holds at least one year of filings, annexes hold only filings older than about a year.

### 6. Large parsed results exceed one document; a fragment store and a batched-mutation loop already exist

| Limit | Value | Source |
| --- | --- | --- |
| Approved SEC body | 16 MiB | `resourcePolicy.ts:118` |
| Convex document | 1,048,576 bytes | `resourcePolicy.ts:355` |
| Array values | 8,192 | `resourcePolicy.ts:356` |
| Node action | 600 s | `resourcePolicy.ts:69` |
| SEC rate | token bucket 8 per second | `resourcePolicy.ts:217` |
| SEC timeout, attempts | 10 s, 2 | `resourcePolicy.ts:201-202` |
| Purge batch | 100 | `resourcePolicy.ts:341` |

- `retainedText.ts` stores text as `retainedTexts` (manifest: hash, size, fragment hashes) plus `retainedTextFragments` (one per index, ≤ `TEXT_FRAGMENT_CHARACTERS`, 60 Ki characters). `stageRetainedText(ctx, key, fragment)` appends in order, verifies each fragment hash and the rolling SHA-256, rejects conflicts; `completeRetainedText` and `retainedTextFragment` read back with hash checks; `adoptRetainedTextKey` transfers ownership. Its doc comment: callers enforce their own authority on every stage.
- `ctx.storage` is used for captures and evaluations (`retrievalEvaluation.ts:248`, `dossierPurge.ts:70`), with explicit release when no record references the blob.
- `dossierPurge.ts` deletes one `DOSSIER_PURGE_BATCH` per mutation and reports whether rows remain; the action `purgeResearchDossiers` (`:654`) loops until none remain (not a scheduled chain).

### 7. Framing outcomes are typed `unavailable` codes; a rate limit stops the read with one receipt

- `observeWorkbenchDocumentaryProvider` (`sourceCaptureActions.ts:954-1074`) records `started`, returns `allowance_exhausted`/`budget_exhausted` without dispatch, returns `operation_outcome_unknown` when admission says not to execute, records `execution_deadline` as `not_dispatched` when no time remains, runs dispatch under `AbortSignal.timeout(min(available, timeout))`, and records failure with the observed `dispatchOutcome`.
- "One attempt" is per step key: attempt is always 1 and the key is `workbench:<requestId>:<stepKey>`, so one submissions read and one filing read per request.
- `sec_rate_limit` comes from a refused reservation or a 429; for `sec_submissions` it is not in the soft list, so the whole read returns `unavailable` (test `workbench-public-context.test.ts:232-237`: one receipt).
- Stale generation or lost authority surfaces as a thrown `forExecution` error inside dispatch, recorded as a failed attempt.

## Code References

Key files, not exhaustive.

- Framing read: `convex/sourceCaptureActions.ts` (954-1074 observer, 1081-1178 `readPinnedPublisher`, 1182-1330 SEC read), `convex/workbenchPublicContext.ts` (64 `framingSecReadInput`, 328 `secWithinMission`), `convex/domain/framingUrls.ts:37`, `convex/domain/documentaryAccess.ts:348`.
- Transport: `convex/sourceActions.ts:425` `requestPinnedPublicSource`, `convex/sources/preparationSec.ts` pinned adapter.
- SEC adapter: `convex/integrations/sec.ts` (318 parser, 380 date, 405 resolver).
- Company resolution: `convex/companyResolution.ts` (112, 328-360, 429-458, 1040-1150), `convex/researchLaunch.ts:147-156`, `convex/researchWorkflow.ts:97`.
- Receipts: `convex/providerCalls.ts` (324 rate limit, 479 `recordAttempt`), `convex/execution/providerReceiptValidators.ts`, `convex/qualificationUsage.ts:51`.
- Storage and limits: `convex/execution/retainedText.ts`, `convex/execution/tableValidators.ts:211-234`, `convex/dossierPurge.ts`, `convex/resourcePolicy.ts`.

## Architecture Documentation

SEC access splits along two lines: an injected-dependency adapter (`createSecCompanyResolver`) whose safety depends on the `fetch` each caller supplies, and the framing path, which owns its transport and checks authority at every hop. Receipt identity is encoded in the operation key and enforced by `recordAttempt` branches keyed on operation, service and step. Convex remains the state owner; large bodies are stored as hash-verified fragments, and multi-batch work runs as an action looping over mutations.

### 8. The pinned transport can run only in a `"use node"` module

`requestPinnedPublicSource` imports `node:https`, `node:dns/promises`, `node:net` and `node:crypto` (`sourceActions.ts:3-7`). Convex guidelines (`convex/_generated/ai/guidelines.md:107`) require `"use node"` for actions using Node built-ins, kept apart from files exporting queries or mutations; `fetch` alone works in the default runtime. `companyResolution.ts` has no `"use node"` and also exports queries and mutations (`persistPreflight`, `verifyRevalidation`, `getRunCompany`), so its `preflight` and `revalidateRun` actions cannot call the pinned transport where they live today. Which module hosts them is a TDD choice.

## Open Questions

None. The annex shape rests on the SEC's description plus three concordant secondary sources, not on an official schema; a recorded annex fixture in tests will pin the shape the code relies on.
