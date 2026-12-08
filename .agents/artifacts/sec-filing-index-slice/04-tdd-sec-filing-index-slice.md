---
type: design-tdd
repos:
  - identifier: "agentic-resilience-workbench-proto"
    sha: "1458b90f0b16db7a2d1647cf99042063e32171ab"
flow: tdd
status: approved
---

# Technical Design: SEC filing index slice

Inputs: [request](01-request-sec-filing-index-slice.md), [research](03-research-sec-filing-index-slice.md), and the starting design in `.agents/artifacts/framing-v16-qualification-corrections/04-tdd-qualification-corrections.md` ("Deferred: SEC filing index slice"). The decided points carried from that design are one owner of SEC filing facts, one module that downloads for it under the operation `refresh_filing_index` (the v16 single function `refreshSecFilingIndex(cik, cause)` became two entry points, see Program Design), the pinned transport for every cause, one row per `(cik, accessionNumber)`, a scheduled batched fill, and preflight as the first fill.

## System Design

Approved by the user on 2026-12-08.

Six decisions, each answering a finding of the third review of the v16 design.

| Order | Decision | Review finding |
| --- | --- | --- |
| 1 | How database-runtime callers reach the Node network path (**decided**) | HIGH runtime split |
| 2 | Receipt identity per cause, annex URL binding (**decided**) | HIGH one operation, three authorities |
| 3 | Where parsed rows wait for the fill (**decided**) | HIGH fill payload |
| 4 | Per-step result contract (recent file, annexes) (**decided**) | HIGH result contract |
| 5 | Transport extraction and the legacy resolver (**decided**) | MEDIUM transport characterization |
| 6 | Preflight principal and receipt identity (**decided**: authenticated user, before admission) | MEDIUM preflight identity |

### Company resolution splits along the runtime line; every SEC download runs in Node

Decided 2026-12-08. The pinned transport imports `node:https`, `node:dns/promises` and `node:net` (`convex/sourceActions.ts:3-7`), so it runs only in a `"use node"` file, and such a file cannot export queries or mutations (`convex/_generated/ai/guidelines.md:107`). `convex/companyResolution.ts` mixes both today, so its actions move to a Node sibling, following the existing `<domain>Actions.ts` pattern (`sourceCaptureActions.ts` beside `workbenchPublicContext.ts`).

```diff
 convex/
 ├── companyResolution.ts         # default runtime: queries, mutations (persistPreflight, verifyRevalidation, getRunCompany, website caches)
+├── companyResolutionActions.ts  # "use node": search, preflight, ensureRunCompanyWebsite, revalidateRun
+├── secFilingIndex.ts            # default runtime: index rows, fetch records, filingFacts query, settlement and fill mutations, refresh_filing_index admission
+└── secFilingIndexActions.ts     # "use node": refreshCompanyFilings, findSecFiling and their SEC downloads
```

```mermaid
flowchart LR
    subgraph "use node"
      PF[companyResolutionActions.preflight]
      RV[companyResolutionActions.revalidateRun]
      FR[sourceCaptureActions framing read]
      FN[refreshCompanyFilings / findSecFiling]
    end
    subgraph default runtime
      CR[(companyResolution: preflights, runs)]
      IDX[(secFilingIndex: rows, fetch records)]
    end
    PF --> FN
    RV --> FN
    FR --> FN
    FN -- runMutation --> IDX
    PF -- runMutation --> CR
    RV -- runMutation --> CR
```

- Every caller of the index entry points runs in Node and calls them as functions: no action-to-action hop.
- `search` moves too, so the legacy resolver can use the pinned transport (see "One protected SEC request for every caller").
- References change: `api.companyResolution.{search,preflight,ensureRunCompanyWebsite}` in four components and five test files, and `internal.companyResolution.revalidateRun` in `convex/researchWorkflow.ts:97`. Plain helpers imported by tests (`preflightCompanyWithResolver`, `withWebsiteTimeout`, website backfill helpers) stay with the code that uses them; Program Design settles their home.

### One operation `refresh_filing_index`, admitted by a function the index owns

Decided 2026-12-08: the index-owned admission shape below.

Every SEC call records a `providerCalls` receipt before dispatch through `recordAttempt` (`convex/providerCalls.ts:479`), which picks its checks from the operation name and `stepKey`. Today each cause has its own name and checks:

| Cause | Operation and step | Checks at admission | Key |
| --- | --- | --- | --- |
| preflight | `revalidate_company` | none beyond the action's `getAuthUserId` and `authorizeProvider` | `preflight:<authUserId>:<cik>:<ms>:revalidate_company:<url>` |
| revalidation | `revalidate_company`, `check_public_evidence` | run `running` at the same generation (`:900-925`) | `run:<runId>:workflow:2:generation:<g>:revalidate:revalidate_company:<url>` |
| framing read | `framing_context_read`, `sec_submissions` | request, mission, generation, attempt 1, input hash from `framingSecReadInput`, Pi lease (`:541-655`); settlement re-checks identity (`:1349-1357`) | `workbench:<requestId>:sec_submissions` |

Three shapes are possible for the index's own downloads (recent file and annexes):

| | One operation, admitted by an index-owned function (**decided**) | One operation, new branch inside `recordAttempt` | Each cause keeps its current operation |
| --- | --- | --- | --- |
| Where the cause rules live | one function beside the index, reached by an early return at the top of `recordAttempt`, as mission model attempts already are (`providerCalls.ts:486-492` → `reserveMissionModelAttempt`, `execution/providerCallReceipts.ts:685`); it handles admission and settlement, calls the shared checks the early return skips (publication hold, `browser_test` qualification, idempotency, settlement), and refuses a receipt matching no cause | interleaved with the existing framing, run and preparation branches of a 1,541-line module | existing branches; the framing branch gains annex step keys and `framingSecReadInput` gains annex inputs |
| Cause selection | `stepKey` (`filing_index_preflight`, `filing_index_revalidation`, `filing_index_framing_miss`) selects required and forbidden fields; the framing-miss shape calls the existing request, generation and lease checks | same | operation name, as today |
| Fill provenance | one key format, `<scope>:refresh_filing_index:<url>` | same | three key formats |
| Framing allowance and accounting | `technical`, outside the readings allowance (as decided in the v16 design) | same | annexes count as `acquisition`, and against the readings allowance in runs without `framingSecReads: "within_mission"` |
| Other changes | the index-owned function runs the `browser_test` qualification checks itself (see Contracts), label in `src/lib/presentation/research-copy.ts:1022` | `browser_test` SEC allowlist (`:705`) and label | none |

Common to all three: an annex receipt is admitted only when the same scope holds a successful recent-file receipt whose validated snapshot lists that annex name; the URL is built server-side as `https://data.sec.gov/submissions/<name>` and enters both the key and the input hash. The recent file's annex names are kept in its fetch record (next section).

### The action settles, then schedules fill jobs; an incomplete index is completed on the next miss

Decided 2026-12-08: the user accepts an incomplete index completed by the next miss, so no staging table and no all-or-nothing delivery.

The v16 design scheduled `fill` with the rows as arguments; the third review refused a payload stored on the receipt. Platform facts ([Convex limits](https://docs.convex.dev/production/state/limits), [scheduling](https://docs.convex.dev/scheduling/scheduled-functions), checked 2026-12-08):

| Limit | Value |
| --- | --- |
| Document | 1 MiB (`resourcePolicy.ts:355`) |
| Array values in any argument or document | 8,192 (`resourcePolicy.ts:356`) |
| Function arguments | 16 MiB (Node action arguments: 5 MiB) |
| One scheduled function's arguments | 4 MiB |
| All functions scheduled by one mutation | 1,000 functions, 16 MiB of arguments |
| Scheduling from an action | not atomic: some jobs may be scheduled before the action fails |
| Approved SEC body | 16 MiB (`resourcePolicy.ts:118`) |

Two premises of the first draft were wrong (independent review, verified 2026-12-08): `convex/dossierPurge.ts:654` is an action loop calling mutations, not a scheduled chain; and mutations can read `ctx.storage` blobs within `filesRead`/`fileReadBytes` limits (`node_modules/convex/src/server/storage.ts:198`). Converting columnar arrays to row objects repeats field names, so kept rows are not guaranteed smaller than the body until measured.

Shared by every option: a fill that never lands never erases the answer already parsed for the caller; a partial index is correct because every row stands alone, and a later miss fetches again. When two fetches of the same CIK race, the row keeps the fact from the fetch settled last (the fetch record's immutable `(settledAt, fetchId)`; the receipt's `completedAt` is rewritten at settlement, `providerCalls.ts:1436`), not from the job that ran last.

```mermaid
sequenceDiagram
    participant A as downloadAndRecord (Node)
    participant R as recordAttempt (mutation)
    participant S as recordFilingIndexFetch (mutation)
    participant F as fill (scheduled mutation)
    A->>A: dispatch, parse, validate CIK and rows
    A->>R: settle receipt succeeded
    A->>S: receipt id, annex names, row count
    S->>S: require succeeded receipt, insert fetch record (cik, url, annex names)
    A->>F: schedule one job per chunk (awaited, not run)
    A-->>A: answer the caller from the parsed rows
    F->>F: read the fetch record, upsert chunk rows
```

| | Settle, then the action schedules chunk jobs (**decided**) | Rows ride in jobs scheduled by the settlement mutation | Rows staged in a table, `fill(providerCallId, cursor)` |
| --- | --- | --- | --- |
| Delivery after interruption | jobs already scheduled survive; the rest are lost and the next miss refetches | all or nothing with settlement | complete: the chain resumes from the cursor |
| New storage | fetch record only | fetch record only | fetch record and staging table |
| Size bound | per job only: 4 MiB of arguments, 8,192 rows | 16 MiB for all rows in one mutation call | per staging document and per transaction |
| Extra states to test | none beyond the fill itself | cumulative argument limits and settlement rollback | incomplete upload, closing the stage, replay, cursor resume, orphan sweep that spares active stages |
| Caller latency | settlement plus scheduling calls | one settlement call | staging writes plus settlement |

### Result contract per step

Decided 2026-12-08, after an independent review whose cited facts were checked in code.

Each index download walks at most: recent file, then the annexes listed by that validated recent file. Preflight and revalidation fetch the recent file only (they need the company), and revalidation still returns `secFilingCount` and `filings` (`companyResolution.ts:1141`).

**Annex order, not an exclusive year filter.** No SEC source bounds the gap between an accession's two-digit year and its `filingDate`, so no annex is excluded. Annexes are deduplicated and walked in declared order, those whose `filingFrom`–`filingTo` years cover the accession year (compared modulo 100, no century assumed) first. `filings.recent` always holds at least one year of filings, so annexes matter only for filings older than about a year.

**Attempts.** `TECH.md:285-289` rules every retry; its exact application is under "Retries and telemetry" in "Contracts the implementation relies on".

| Cause | First attempt | Second attempt |
| --- | --- | --- |
| `framing_miss` | one per URL per framing request; admission requires `attempt === 1` | never |
| `preflight`, `revalidation` | fresh rate grant and authority check before dispatch | only under the retry rule in "Contracts the implementation relies on"; never after a timeout or unknown outcome |

For every cause, an expired `started` receipt is settled `attempt_outcome_unknown` and never re-dispatched; today `existingProviderAttempt` re-authorizes it when the call carries neither `preparationId` nor `missionId` (`execution/providerCallReceipts.ts:598`), and the resolver retries timeouts as `SecRetryableError` (`integrations/sec.ts:69`, `:484`) because preflight and revalidation do not select `retryPolicy: "confirmed_response"`.

**Outcomes.**

| Outcome at a step | `framing_miss` | `preflight`, `revalidation` |
| --- | --- | --- |
| Accession found with a valid `YYYY-MM-DD` date | stop; answer with the filing | n/a |
| Accession found without a valid date, or twice with different dates in one file | treated as not found here; conflicting entries are not written | conflicting entries are not written |
| Parsed, accession absent | next annex; none left → `filing: unknown`, document read continues | n/a |
| Root CIK differs from the requested CIK | `filing: unknown`, read continues; nothing filled, no annex admitted | identity failure, as today |
| `filings.files` absent, empty or malformed; annex name not matching `CIK<this CIK>-submissions-NNN.json` | no annex admitted; a valid recent answer stands | no effect on identity |
| Columns of different lengths, a required column missing, or a malformed accession | the filing list is rejected; nothing filled; `filing: unknown` | company identity stands, nothing filled (`PRODUCT.md:41`) |
| Provider, URL or parse failure; unknown dispatch | stop; `filing: unknown`; read continues | fail; retry only under the attempt rule above |
| SEC rate limit (local grant refused or HTTP 429) | stop; the read is deferred with `sec_rate_limit`, as today (also for an annex: the document body needs the same SEC limit) | refused grant: wait within the same attempt; HTTP 429: retry under the attempt rule |
| HTTP 403 (SEC throttling or undeclared-tool page) | stop; `filing: unknown`; read continues; no retry | fail; no retry |
| Deadline, cancellation, stale generation | the read stops, as today; one deadline covers every file of the walk | fail as today |
| Fill scheduling fails after a successful fetch | the answer stands; the failure is logged apart from provider failures | same |

SEC throttles with HTTP 403 and an HTML page titled "Request Rate Threshold Exceeded", without `Retry-After`; it returns 403 for an undeclared user agent too ([py-edgar issue, 2021](https://github.com/joeyism/py-edgar/issues/24); measurements published on 2026-10-17 and 2026-11-16 by [DataImpulse](https://dataimpulse.com/blog/sec-edgar-api/) and [Edgrapi](https://edgrapi.com/blog/sec-edgar-403-forbidden); the [SEC developer page](https://www.sec.gov/about/developer-resources) states the 10 requests per second limit but no status code; checked 2026-12-08). Decided by the user on 2026-12-08: a 403 stays a definitive failure, never parsed from its page and never retried. `sec_rate_limit` therefore comes in practice from the local grant (8 requests per second, `resourcePolicy.ts:217`); the 429 handling stays for a provider that would send it.

Accepted limit: a long annex walk can use the read's remaining time before the document body is fetched; no sub-budget is invented for it.

### One protected SEC request for every caller

Decided 2026-12-08: one pinned SEC request, extracted from `readPinnedPublisher`, used by every caller.

Today three code paths send SEC requests:

| Path | Used by | Protection |
| --- | --- | --- |
| `readPinnedPublisher` (`sourceCaptureActions.ts:1081`) | framing read | authority before DNS, pinned address, SEC redirects refused, 16 MiB bound, one rate grant, `observeDispatch` |
| `preparationSecResolver` fetch adapter (`sources/preparationSec.ts:17`) | Sources preparation, through `createSecCompanyResolver` | a second copy of the same pinned steps, without `observeDispatch` |
| `globalThis.fetch` given to `createSecCompanyResolver` | company search, preflight, revalidation (`companyResolution.ts:335`, `:1098`), evidence retrieval (`evidenceActions.ts:446`) | redirects followed, address not pinned, JSON body unbounded (`integrations/sec.ts:475`); evidence retrieval also ignores a refused rate grant (`evidenceActions.ts:450`) |

After this slice, preflight and revalidation go through `refreshCompanyFilings`; company search and evidence retrieval still use the resolver.

| | One pinned SEC request, extracted from `readPinnedPublisher`, used directly by framing and the index and given as `fetch` to the resolver (**decided**) | Extract for framing and the index only |
| --- | --- | --- |
| Copies of the pinned steps | one; the preparation adapter is rebuilt on it | two (framing/index and preparation) |
| Search and evidence retrieval | pinned, redirects refused, body bounded, rate grant honored | unchanged |
| Resolver changes | bounded JSON read; `retryPolicy: "confirmed_response"` for every caller | none |
| Before extraction | characterization tests at the framing-read boundary (see Program Design tests): request headers, refused SEC redirect, unexpected media type, dispatch outcome | same |

User-agent rule: each caller keeps its current rule, passed to the shared request: framing, preparation and evidence fall back to the built-in identifier; company search, preflight and revalidation fail with a typed missing-configuration outcome when `SEC_USER_AGENT` is unset.

### Preflight stays open before admission; receipts are scoped by the authenticated user

Decided 2026-12-08, replacing an earlier same-day decision that required an admitted visitor: that decision contradicted the product contract ("Search and preflight are available before workspace admission. Non-billable preflight means no dossier or analysis reservation, not a promise of zero provider-credit use.", `PRODUCT.md:55`), and the user confirmed the product behavior. Before admission there is no visitor, so the review finding "distinct receipts per visitor" (`01-request-sec-filing-index-slice.md:21`) is met by the authenticated user, the only principal that exists at that point.

- Principal: `getAuthUserId(ctx)`, read server-side as today (`companyResolution.ts:365`, `:437`), never from arguments. Receipt keys stay `search:<authUserId>:<ms>` and `preflight:<authUserId>:<cik>:<ms>`, so two users never share a receipt.
- `authorizeProvider` (`runWorkspace.ts:223-240`) is unchanged: without a `runId` it admits any authenticated user and refuses a test-data workspace. Its other caller without a run, manual URL submission (`sourceActions.ts:782`), keeps the same behavior.
- Spend exposure is the one the product accepts: SEC calls are free and rate-granted by `requestPinnedSec`; Exa website enrichment stays best effort and cache-first, as today.

Facts kept for the follow-up slice: the admission rule has one owner, `readWorkspace` (`runWorkspace.ts:47-58`: authenticated, `visitors.status === "active"`, workspace), with `requireWorkspaceRun` for run ownership; five functions re-implement the active-visitor check inline instead of calling it (`sources.ts:440` and `:556`, `researchLaunch.ts:28`, `companyResolution.ts:538`, `evidenceArtifacts.ts:980` for the admin role). `convex-helpers` 0.1.137 is installed and exposes `server/customFunctions`; the project does not use it. The follow-up slice introduces wrapper builders that remove these copies and needs two action builders: authenticated before admission (search, preflight, manual URL submission) and admitted (everything bound to a dossier).

### Contracts the implementation relies on

Added 2026-12-08 after an independent review of this section; its cited facts were checked in code.

**Authority per cause.** `recordAttempt` routes both admission (`started`) and settlement of `refresh_filing_index` to the index-owned function; the early return precedent covers admission only (`providerCalls.ts:486`), and generic settlement compares identity only for framing lookups (`:1349`), so settlement must not fall through.

| | `filing_index_preflight` | `filing_index_revalidation` | `filing_index_framing_miss` |
| --- | --- | --- | --- |
| Principal, derived server-side | authenticated user (`getAuthUserId`), admission not required (`PRODUCT.md:55`) | run and `executionGeneration` read from the run | framing request, mission, generation; Pi lease when the request operation is `read_public_context` |
| Required fields | none of run, mission, request | `runId`, `executionGeneration`, `workflowVersion: 2` | `operationRequestId`, `missionId`, `runId`, `corpusRevisionId`, `executionGeneration`, `workflowVersion`, `attempt: 1`; `piLease` for `read_public_context` only (corrected 2026-12-08: scheduled `acquire_document` reads carry no lease, `providerCalls.ts:649-651`) |
| Forbidden fields (each shape also forbids `preparationId`, `sourceId`, `invocationId`, `acceptedDecisionId`, `termination`) | `runId`, `missionId`, `operationRequestId`, `corpusRevisionId` | `missionId`, `operationRequestId` | none beyond the common list |
| Scope in the key | `preflight:<authUserId>:<cik>:<ms>` | `run:<runId>:workflow:2:generation:<g>:revalidate` (as today, `companyResolution.ts:1127`) | `workbench:<requestId>` |
| Admission checks | authenticated; `authorizeProvider` refuses a test-data workspace (unchanged) | run `running` at that generation | `requirePublicContextRequest`, confirmed SEC reference with this CIK; lease for `read_public_context`, existing `acquire_document` checks otherwise |
| `browser_test` qualification | n/a | `requireBrowserQualification` with `refresh_filing_index` accepted for SEC | `requireQualifiedBrowserMission` |
| Settlement compares | key, input hash, attempt, step | key, input hash, attempt, step, run, generation, workflow version | key, input hash, attempt, step, request, mission, run, corpus, generation, workflow version (as `providerCalls.ts:1349-1357`) |

Every cause: CIK and URL are bound by the input hash `{cik, url}`; the URL is the recent-file URL of that CIK or an annex URL admitted below; authority and cancellation are rechecked before DNS, after any wait, and before dispatch. A stale framing caller still settles the receipt with what happened; settlement records facts and never advances the dossier. Paid-work switch: outside qualification runs, the global switch blocks Exa and model calls only (`providerCalls.ts:929`) and is not extended to SEC; inside a `browser_test` run, the index-owned function calls `requireBrowserQualification` or `requireQualifiedBrowserMission` itself (both refuse when the switch is off, `execution/providerCallReceipts.ts:49-60`), because the early return bypasses the existing branch at `providerCalls.ts:657-725`.

**Fetch record and provenance.** One `secFilingIndexFetches` document per successful download (CIK, URL, recent or annex, parent fetch, annex names, row count, settlement time, and the receipt id until dossier purge clears it; fields in Program Design, Schema), written once by `recordFilingIndexFetch` right after settlement and never changed; a crash between the two leaves a succeeded receipt without rows, and the next miss fetches again.

- An annex is admitted only for a name in `annexNames` of a recent-file fetch of the same CIK and scope; its CIK comes from that parent (an annex body has no CIK).
- The root-CIK check applies to the recent file only.
- Read path: `filingFacts(cik, accession)` hit → answer without a fetch; miss → `findSecFiling`; a fill still pending counts as a miss.
- The date evidence of a framing read keeps the `fetchId` of the fetch record that established it (new optional field on the `sec_field` origin, `domain/documentDates.ts:5`), so later index updates and dossier purges never change what a recorded reading cites.

**Fill jobs.** Each index row stores its own order pair `(settledAt, fetchId)`, so an upsert reads only the existing row and the fetch record, never the receipt (a purge may have removed it). Rows are validated for format only (accession `NNNNNNNNNN-NN-NNNNNN`, `filingDate` `YYYY-MM-DD`, non-empty `form` and `primaryDocument`); no field length cap is invented. Job size comes from platform limits only: a chunk holds at most `CONVEX_MAX_ARRAY_VALUES` rows and the 4 MiB scheduled-argument limit measured on the chunk, and a job that runs short of transaction room, measured as `convex/domain/sourceRevisionHistory.ts:288` does, schedules its remaining rows as a new job.

**Ordering and replay.** When two fetches disagree on an accession, the row keeps the fact from the fetch with the greater `(settledAt, fetchId)`; the pair is immutable, so job order and replays cannot change the winner. A replayed job or settlement is a no-op.

**Retries and telemetry.** Every SEC retry in scope follows `TECH.md:285-289` exactly, for JSON (`requestJson`) and HTML (`retrieveDocumentHtml`, `integrations/sec.ts:587`) alike, and for every caller: a second attempt only after HTTP 408, 429, 500, 502, 503 or 504; never after a timeout or unknown outcome; not before the later of the first attempt's settlement plus `PREPARATION_RECOVERY_COOLDOWN_MS` (15 s, `resourcePolicy.ts:409`, the existing owner of the `TECH.md` cooldown; no new literal) and its recorded `Retry-After`. Admission of attempt 2 derives that earliest time from attempt 1's persisted `completedAt` and `retryAfterAt` (the provider `Retry-After`) with the rule `nextPreparationAttempt` already owns (`domain/sourcePreparationAuthority.ts:306`, failure classes from `preparationFailureClass`, `:255`), and refuses attempt 2 earlier, so a retry cannot skip the cooldown by restarting the action. `framing_miss` never makes a second attempt. The shared pinned request returns status, `Retry-After` and the dispatch observation, and every receipt records them (the evidence adapter drops them today, `evidenceActions.ts:453`). Both resolver loops treat 408 as retryable (today only 429 and 5xx are, `integrations/sec.ts:463`, `:587`).

**Preflight principal.** `authorizeProvider` keeps its boolean contract. Preflight passes `{ authUserId }` from `getAuthUserId` into `CompanyCause`; the receipt key carries it, and `recordFilingIndexAttempt` compares the key scope with `getAuthUserId(ctx)` in the mutation itself (the action's identity reaches mutations it runs, as `persistPreflight` already relies on, `companyResolution.ts:260`).

**First fill.** Preflight starts the first fill; framing reads find the rows once its jobs have run, and before that they miss and refresh as usual.

## Program Design

Approved by the user on 2026-12-08.

This section shows the code shape and the contracts between modules. The rules it implements are stated once, in System Design; the outline carries the file-by-file steps.

### Four new modules; existing modules narrow

```diff
 convex/
 ├── companyResolution.ts           # queries, mutations, plain helpers (persistPreflight, verifyRevalidation, website caches, preflightCompanyWithResolver)
+├── companyResolutionActions.ts    # "use node": search, preflight, ensureRunCompanyWebsite, revalidateRun, createPublicCompanyResolver, resolveWebsiteForCompany (moved)
+├── secFilingIndex.ts              # rows, fetch records, filingFacts, recordFilingIndexAttempt, recordFilingIndexFetch, fill
+├── secFilingIndexActions.ts       # "use node": refreshCompanyFilings, findSecFiling, private downloadAndRecord
 ├── sources/
+│   ├── pinnedSecRequest.ts        # "use node": requestPinnedSec, the one protected SEC request
 │   └── preparationSec.ts          # rebuilt on requestPinnedSec
 ├── sourceCaptureActions.ts        # framing SEC read: filingFacts, then findSecFiling on a miss
 ├── providerCalls.ts               # first statement: refresh_filing_index → recordFilingIndexAttempt (both phases)
 ├── integrations/sec.ts            # parseSubmissionsFile; resolver retry rule; company list cache without fetch identity
 ├── dossierPurge.ts                # providerCalls step clears providerCallId on the fetch record first
 └── resourcePolicy.ts              # CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES (platform limit, beside CONVEX_MAX_ARRAY_VALUES)
```

```text
framing read (sourceCaptureActions)
  runQuery secFilingIndex.filingFacts(cik, accession)    hit → date + fetchId
  miss → findSecFiling(ctx, cik, accession, framingCause)
           for url in [recent, ...annexes, covering annexes first]
             downloadAndRecord(url)
               recordAttempt(started)  → recordFilingIndexAttempt: admit
               requestPinnedSec(url, accept, guard)      one grant, one dispatch
               parseSubmissionsFile
               recordAttempt(settled)  → recordFilingIndexAttempt: settle
               recordFilingIndexFetch                     → fetchId
               try scheduler.runAfter(0, fill, { fetchId, rows }) per chunk
               catch → log sec_index_fill_unscheduled; the answer stands
             found → return
preflight / revalidateRun (companyResolutionActions)
  refreshCompanyFilings(ctx, cik, companyCause)          recent file only → company, rows
```

### `recordAttempt` hands `refresh_filing_index` to the index for both phases

The routing is `recordAttempt`'s first statement: the generic mission branch would reject a framing-miss receipt carrying `missionId` without `invocationId` (`providerCalls.ts:721`, `:771`), and the shared replay guard (`:1386`) does not cover this operation. `recordFilingIndexAttempt` lives in `secFilingIndex.ts` and calls the helpers of `execution/providerCallReceipts.ts` directly:

```text
started   publication hold → shape for stepKey (Contracts table) → cause authority → browser_test qualification
          → attempt 2 only: attempt 1 transient (preparationFailureClass), now ≥ its earliest retry time, attempt ≤ cause maximum
          → idempotency by (key, attempt): same identity → existing receipt; other identity → attempt_identity_conflict
          → insertProviderReceipt
settled   load by (key, attempt) → identity equal (Contracts table) else attempt_identity_conflict
          → already settled: same outcome → return without write; other outcome → attempt_identity_conflict
          → patch status, httpStatus, retryAfterAt, dispatchOutcome, completedAt (existing receipt fields)
```

The key names the logical operation and excludes the attempt, as the resolver loop does (`integrations/sec.ts:414`); a receipt is selected by key and attempt, as existing admission does (`providerCalls.ts:1010-1017`).

### `requestPinnedSec` is the one protected SEC request

```ts
// convex/sources/pinnedSecRequest.ts ("use node")
export type SecRequestGuard = {
  checkAuthority: () => Promise<void>                   // throws when the caller lost authority
  reserveGrant: () => Promise<{ retryAfter?: number }>  // internal.providerCalls.reserveSecRateLimit
  signal: AbortSignal                                   // caller deadline and cancellation
  deadlineAt: number    // framing: the read's deadline; company causes and resolver: now + DEFAULT_SEC_TIMEOUT_MS per attempt
  observeDispatch?: ObserveProviderDispatch
  userAgent: string                                     // resolved by the caller (User-agent rule)
}
export class SecGrantRefused extends Error { retryAfter: number }   // local refusal, nothing dispatched

/** authority → validate and pin → authority → reserveGrant (refused → SecGrantRefused) → authority
 *  → one GET to the pinned address, body bounded by MAX_APPROVED_SOURCE_BYTES.
 *  3xx → refused (sec_filing_identity_changed); other non-2xx → returned with status and headers, body unchecked;
 *  2xx → media type must match `accept` (source_read_unavailable). */
export async function requestPinnedSec(url: string, accept: "json" | "document", guard: SecRequestGuard,
  extraSignal?: AbortSignal): Promise<Response>
```

The rate grant has one owner: the resolver's `reserveRequest` dependency is removed (`integrations/sec.ts:420`). A refused grant is not an attempt; how each cause handles it is in the Result contract.

The resolver keeps its `fetch` dependency (`integrations/sec.ts:32`). Its company list cache stops keying on that function's identity (`:758`, `:766`), because a guard is per call and the list is the same public data for every caller:

```diff
 createSecCompanyResolver({
-  fetch: globalThis.fetch,
+  fetch: (url, init) => requestPinnedSec(String(url), acceptOf(init), guard, init?.signal ?? undefined),
   ...
 })
 loadCompanyIndex()
-  cachedCompanyIndex.fetchRef === dependencies.fetch && now < expiresAt
+  now < expiresAt
-  inFlightCompanyIndex.fetchRef === dependencies.fetch
+  inFlightCompanyIndex !== null
```

### Two entry points share one private download step

Decided 2026-12-08: two functions, because company causes and framing need different results and attempt counts.

```ts
type CompanyCause =
  | { kind: "preflight"; authUserId: Id<"users"> }       // from getAuthUserId
  | { kind: "revalidation"; runId: Id<"researchRuns">; executionGeneration: number }
type FramingCause = DocumentaryProviderRequest & { signal: AbortSignal; deadlineAt: number }   // sourceCaptureActions.ts:546; piLease per the Contracts table

/** Recent file only. */
export async function refreshCompanyFilings(ctx: ActionCtx, cik: string, cause: CompanyCause)
  : Promise<{ company: SecCompanyMatch; filingCount: number; filings: SecFilingRow[] }>

/** Recent file, then annexes. */
export async function findSecFiling(ctx: ActionCtx, cik: string, accessionNumber: string, cause: FramingCause)
  : Promise<
      | { status: "found"; filing: SecFilingRow; fetchId: Id<"secFilingIndexFetches"> }
      | { status: "unknown" }
      | { status: "unavailable"; code: "sec_rate_limit" | "execution_deadline" }
    >

type SecFilingRow = { accessionNumber: string; form: string; filingDate: string; primaryDocument: string }
```

The Result contract maps to these returns:

| Result contract row | `findSecFiling` | `refreshCompanyFilings` |
| --- | --- | --- |
| found with a valid date | `found` | n/a |
| no valid date, conflicting dates, parsed miss after the last annex | `unknown` | n/a |
| root CIK mismatch, provider or URL failure (including HTTP 403), unknown dispatch | `unknown` | throws `sec_identity_mismatch` or `sec_provider_failed` |
| malformed filing list, valid company identity | `unknown` | company with `filings: []` |
| `SecGrantRefused` or HTTP 429 | `unavailable: sec_rate_limit` | refused grant: waits and calls again within the attempt; 429: retry rule, then throws |
| no time left before a dispatch | `unavailable: execution_deadline` | throws |
| missing `SEC_USER_AGENT` | n/a (built-in identifier) | throws `sec_not_configured` |
| cancellation, stale generation, lost authority | throws | throws |
| fill scheduling fails, wholly or partly | answer unchanged; `sec_index_fill_unscheduled` logged with the fetch id | same |

`revalidateRun` keeps its simulation branch, `verifyRevalidation` and its return shape (`companyResolution.ts:1040-1150`). `preflightCompanyWithResolver`'s `resolver.revalidate` dependency becomes a `revalidate(cik)` function backed by `refreshCompanyFilings`; enrichment, `persistPreflight` and the analyst-facing messages are unchanged.

### One parser reads the recent file and annexes

```ts
// convex/integrations/sec.ts
export function parseSubmissionsFile(
  value: unknown,
  expected: { kind: "recent"; cik: string } | { kind: "annex" },
): {
  company?: SecCompanyMatch                                                // recent only
  rows: SecFilingRow[]                                                     // valid rows, SEC dashed accession
  annexes: Array<{ name: string; filingFrom: string; filingTo: string }>   // recent only, validated names
  conflictingAccessions: string[]                                          // excluded from rows
  filingsError?: "sec_submissions_malformed"   // columns of different lengths, a required column missing, a malformed accession
}
// throws sec_identity_mismatch when the recent-file root CIK differs from expected.cik;
// company identity is parsed independently of the filing list
```

Accessions keep the SEC dashed form wherever they leave the parser, because snapshots, persisted run filings and primary-document lookup already use it (`sourceDiscoveryActions.ts:157`, `sourcePreparationActions.ts:181`, `companyResolution.ts:1147`, `integrations/secEvidence.ts:58`). `canonicalSecAccession` turns the 18-digit form of an archive URL path into the dashed form; `filingFacts` and `findSecFiling` apply it to their input. `parseEvidenceSnapshot` (`:318`) and `secFilingPublicationTime` (`:380`) are rebuilt on the parser after characterization tests pin their results.

### Schema

```ts
secFilingIndexRows: defineTable({
  cik: v.string(), accessionNumber: v.string(),
  form: v.string(), filingDate: v.string(), primaryDocument: v.string(),
  fetchId: v.id("secFilingIndexFetches"), settledAt: v.number(),   // order pair and provenance, copied from the fetch record
}).index("by_cik_and_accession", ["cik", "accessionNumber"])

secFilingIndexFetches: defineTable({
  providerCallId: v.optional(v.id("providerCalls")), cik: v.string(),
  source: v.union(v.literal("recent"), v.literal("annex")), url: v.string(),
  parentFetchId: v.optional(v.id("secFilingIndexFetches")),
  annexNames: v.optional(v.array(v.string())), rowCount: v.number(), settledAt: v.number(),
}).index("by_provider_call", ["providerCallId"])

// domain/documentDates.ts: the sec_field origin gains fetchId: v.optional(v.id("secFilingIndexFetches"))
```

### Settlement and fetch record are two mutations

Decided 2026-12-08: two steps; the crash gap between them is accepted (next miss fetches again).

```ts
export const recordFilingIndexFetch = internalMutation({
  args: { providerCallId, source, url, parentFetchId?, annexNames?, rowCount },
  // requires a succeeded refresh_filing_index receipt whose input hash is hash({ cik, url }),
  //   cik read from the URL (CIK##########.json or CIK##########-submissions-NNN.json);
  // annex: the parent is a recent fetch of the same CIK and scope and lists the name;
  // replay with the same arguments → existing fetchId; other arguments → attempt_identity_conflict
})
export const fill = internalMutation({
  args: { fetchId, rows },   // cik and settledAt come from the fetch record
  // per accession, keeps the row with the greater (settledAt, fetchId); before each row, hasTransactionRoom(ctx.meta.getTransactionMetrics())
  //   or schedules the remaining rows as a new fill job
})
```

The action cuts `rows` into chunks of at most `CONVEX_MAX_ARRAY_VALUES` rows and `CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES` measured with `getConvexSize`. A job writes only the rows it receives, so its writes stay within the argument size; `hasTransactionRoom` guards its reads and queries.

### Purge clears the receipt link before deleting the receipt

Decided 2026-12-08: dossier purge deletes every receipt of the run (`dossierPurge.ts:290-296`) while the index is shared across dossiers, so dates and rows cite the fetch record, which holds public SEC data only and is never purged. For a `refresh_filing_index` receipt, the `providerCalls` purge step first clears `providerCallId` on its fetch record through `by_provider_call`.

### Existing behavior that changes on purpose

Each change gets a RED test at its boundary before the code changes; everything else is pinned by characterization tests first.

| Behavior | Today | After | Tests that change |
| --- | --- | --- | --- |
| Resolver retry after a timeout | retried (`sec-adapter.test.ts:443` expects two dispatches) | not retried (unknown outcome) | `:443` |
| Rows without `form`/`primaryDocument` columns | parsed (`sec-adapter.test.ts:291`, `simulateSec`) | filing list rejected, company identity kept | `:291`; `src/__tests__/setup/framing-publisher.ts:20` fixtures gain the columns |
| HTTP 408 | terminal | one retry after the cooldown | new |
| Resolver redirects | followed | refused | new |
| Company list cache | per `fetch` function | shared | `resetSecCompanyIndexCache()` added to `beforeEach` in `sec-adapter.test.ts` |

### Tests follow the existing seams

Each row of the Result contract and of the tables above is one test case; this table fixes where each group runs.

| Behavior group | Boundary | Seam |
| --- | --- | --- |
| Framing SEC read, characterized before extraction: URL, pinned address and headers, refused SEC redirect, unexpected media type, 429 and refused grant, dispatch outcome; the same assertions run unchanged after the extraction | `acquireWorkbenchSuppliedReference` through `convex-test` | `requestPinnedPublicSource` mocked as in `src/__tests__/setup/framing-publisher.ts` |
| Transport: redirect status returned, 429 without body, abort during the body, a JSON request answered by a 429 without content type and by an HTML 503 page | `requestPinnedPublicSource`, `requestPinnedSec` | `pinned-https-request.test.ts` (mocked `node:https.request`; no real-socket test is claimed) |
| Parser, resolver retry rule (408 retried once after the cooldown, 501 and timeout not retried), refused redirects, shared cache | `integrations/sec.ts` | injected `fetch`, recorded fixtures |
| Admission and settlement per cause, mixed shapes refused, attempt 2 after a confirmed 503 and its cooldown and refused earlier, after a timeout or beyond the maximum, replays, framing-miss settlement with `missionId` | `recordAttempt` | `src/__tests__/convex/integrations/provider-calls.test.ts` |
| Index walk and every Result contract row; archive-path accession finds the dashed row; lease required for `read_public_context` only; lost authority mid-walk; fetch record for another CIK or scope refused | framing read | new `src/__tests__/convex/integrations/sec-filing-index.test.ts` (`workbench-public-context.test.ts` has 2,479 of 2,500 lines), reusing `framing-publisher.ts` |
| Fill: several chunks, every row replacing an existing one, a job that runs out of transaction room continues in a new job, order pair independent of job order, replay without change, partial scheduling | `fill` through the framing read | same new file |
| Purge: dossier A fills, dossier B records a date, A is purged; B's date still resolves to the fetch record, which has no `providerCallId`, and no receipt of A remains | dossier purge | same new file |
| `revalidateRun` simulation branch and return shape; preflight enrichment and persistence; primary-document lookup still matching a persisted dashed accession | `revalidateRun`, `preflight`, evidence lookup | `research-launch.test.ts:595`, `company-preflight.test.ts`, `sec-provenance-tracer.test.ts:1325` |
| Unauthenticated call refused before any SEC request; authenticated user without a visitor can search and preflight; distinct receipts per user | `search`, `preflight` | `company-preflight.test.ts` |

Falsification checks after green: remove the root-CIK check, let `framing_miss` admit attempt 2, drop the order-pair comparison, re-key the company cache on `fetch`; each must turn a test red.

### Product contract alignment

Checked against `PRODUCT.md` on 2026-12-08.

| Product statement | Consequence in this design |
| --- | --- |
| Search and preflight are available before admission; preflight is not a promise of zero provider-credit use (`:55`) | the principal is the authenticated user; `authorizeProvider` unchanged |
| Website enrichment cannot change legal identity or block a valid selection (`:41`) | enrichment stays best effort; a malformed filing list or a fill failure never blocks a confirmed identity |
| Preserve the existing preflight interaction (`:43`) | no UI change; `api.companyResolution.*` references move to the new module only |
| No raw errors or internal codes in analyst-facing copy (`:170`) | new SEC codes stay internal; preflight and search keep their current messages |
| Missing or corrupt content cannot be silently replaced; provenance stays inspectable (`:122`); attribution survives every handoff (`:149`) | a missing date stays `unknown`, never estimated; a found date cites its fetch record, which survives dossier purge |

## Patterns to Follow

- Node action modules beside database modules: `convex/sourceCaptureActions.ts` (`"use node"`) with `convex/workbenchPublicContext.ts` (queries and mutations).
- Pinned SEC request with authority callbacks: `convex/sources/preparationSec.ts` and `readPinnedPublisher` in `convex/sourceCaptureActions.ts:1081`.
- Dedicated admission reached by an early return in `recordAttempt`: `convex/providerCalls.ts:486-492` → `reserveMissionModelAttempt` (`convex/execution/providerCallReceipts.ts:685`).
- Work bounded by measured transaction metrics: `hasTransactionRoom` in `convex/domain/sourceRevisionHistory.ts:123`, used at `:288`; value size measured with `getConvexSize`: `convex/domain/sources.ts:1243`.
- Admission owner for public functions: `readWorkspace` and `requireWorkspaceRun` (`convex/runWorkspace.ts:47-70`).
- Pinned transport tested with `node:https.request` mocked: `src/__tests__/convex/sources/pinned-https-request.test.ts`; framing transport simulated by mocking `requestPinnedPublicSource`: `src/__tests__/setup/framing-publisher.ts`.

## Scope

- In scope: the index and its fill; `refresh_filing_index` admission; framing, preflight and revalidation on the index; the shared pinned SEC request for every SEC caller, including company search, evidence retrieval and Sources preparation; resolver hardening (bounded JSON, confirmed-response retries, no re-dispatch of unknown outcomes, refused redirects); dossier purge clearing the receipt link of fetch records.
- Reference documents, updated in place once the behavior is delivered (`AGENTS.md`, Document Authority): `context/TECH.md` — the SEC filing date rule (`:114`) gains the shared index and its fetch-record provenance, and the SEC transport statement (`:280`) gains the pinned request, refused redirects and the exact retry rule (the resource table at `:325` is unchanged: SEC attempts and timeout keep their values); `docs/ROADMAP.md` records the capability. The consistency check also searches historical designs for the replaced resolver behavior and adds dated supersession notes. `PRODUCT.md` stays untouched: the design follows it.
- Pending gate, not run in this slice: the testing rules ask for live verification of caching and live external protocols, and the request forbids live qualification without a new mandate. Deterministic tests use recorded SEC fixtures; capturing a large-filer recent file and one annex from SEC, and one live preflight plus framing miss against the local backend, wait for an explicit mandate and are reported as unverified until then.
- Follow-up slices: Sources discovery and the primary-document lookup read the index instead of their own submissions fetch; wrapper builders for public Convex functions replacing the inline admission copies, with a pre-admission action builder for search, preflight and manual URL submission.
- Out of scope: paid qualification.
