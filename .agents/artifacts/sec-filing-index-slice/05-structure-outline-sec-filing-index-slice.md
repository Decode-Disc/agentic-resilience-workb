---
type: structure-outline
repos:
  - identifier: "agentic-resilience-workbench-proto"
    sha: "1458b90f0b16db7a2d1647cf99042063e32171ab"
flow: tdd
---

# SEC filing index slice: Implementation Outline

Eight phases implement the approved [TDD](04-tdd-sec-filing-index-slice.md). Phases 1–3 harden the existing SEC paths before the index exists: one protected request, company actions in Node, the resolver on that request with the `TECH.md` retry rule. Phases 4–7 build the index from the parser outward. Phase 8 updates the reference documents. Each phase starts with a failing test, or with characterization tests for behavior that must not change, at the boundary named in the TDD.

## Desired End State

- Every SEC request goes through `requestPinnedSec`: authority before DNS, pinned address, refused redirects, bounded body, one rate grant, recorded dispatch outcome.
- A framing read takes the filing date from the shared index; on a miss it downloads the recent file, then annexes. A date not found stays `unknown`; a found date cites a fetch record that survives dossier purge.
- Preflight and revalidation fill the index from the recent file. A malformed filing list never blocks a confirmed identity, and preflight stays open before admission.
- SEC retries follow `TECH.md:284-289`: one more attempt only after a confirmed 408, 429, 500, 502, 503 or 504, never after an unknown outcome, never before the persisted cooldown.
- The interface does not change.

## Implementation Overview

- [x] Phase 1: The framing read sends SEC requests through `requestPinnedSec`
- [x] Phase 2: Company resolution actions run in a Node module
- [x] Phase 3: The resolver uses the pinned request and the `TECH.md` retry rule
- [x] Phase 4: One parser reads the recent file and annexes
- [x] Phase 5: The index admits receipts and stores fetch records and rows; purge keeps fetch records
- [x] Phase 6: Framing reads use the index and walk annexes on a miss
- [x] Phase 7: Preflight and revalidation fill the index
- [x] Phase 8: Reference documents describe the delivered behavior

## ✅ Phase 1: The framing read sends SEC requests through `requestPinnedSec`

Every later phase uses the extracted request, so it comes first. The framing read's behavior must not change: characterization tests pass before and after the extraction.

### Change Outline

```diff
 convex/
 ├── sourceCaptureActions.ts      # readPinnedPublisher: the confirmed-SEC hop calls requestPinnedSec; other publishers unchanged
+├── sources/pinnedSecRequest.ts  # "use node": SecRequestGuard, SecGrantRefused, requestPinnedSec (TDD signature)
```

```text
readPinnedPublisher (confirmed SEC)
  guard = { checkAuthority: forExecution(requestId, generation), reserveGrant: reserveSecRateLimit,
            signal, deadlineAt: read deadline, observeDispatch, userAgent: SEC_USER_AGENT || built-in }
  try requestPinnedSec(url, accept, guard)
  SecGrantRefused or 429 → sec_rate_limit          (as today)
  3xx → sec_filing_identity_changed                 (now raised inside requestPinnedSec)
```

Accepted limit: `requestPinnedPublicSource` returns a 429 at its headers but reads other bodies under the 16 MiB bound (`sourceActions.ts:530-595`), so a non-2xx body above 16 MiB or one that never ends is a failure without status. No source shows SEC sending such a body: its documented error pages are small HTML pages (checked 2026-12-08, TDD Result contract).

`sources/preparationSec.ts` keeps its own pinned steps until Phase 3, because it still reserves its grant through the resolver's `reserveRequest`; moving it now would reserve two grants per request.

Tests:

- Characterization, written and green before the extraction, in the new `src/__tests__/convex/integrations/sec-filing-index.test.ts` through `acquireWorkbenchSuppliedReference`, with `requestPinnedPublicSource` mocked as in `src/__tests__/setup/framing-publisher.ts`: URL, pinned address and headers passed to the transport; a refused SEC redirect; an unexpected media type; 429 and a refused grant (one receipt, `sec_rate_limit`); the recorded dispatch outcome.
- `src/__tests__/convex/sources/pinned-https-request.test.ts` (mocked `node:https.request`): redirect status returned, 429 returned without waiting for the body, abort during the body; for `requestPinnedSec`, a JSON request answered by a 429 without content type and by an HTML 503 page is returned with its status and headers, not rejected for its media type (`node:dns/promises` mocked as the external boundary).

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run src/__tests__/convex/integrations/sec-filing-index.test.ts src/__tests__/convex/sources/pinned-https-request.test.ts src/__tests__/convex/integrations/workbench-public-context.test.ts`: characterization and transport tests pass, and the existing framing tests still pass.
- [x] `pnpm convex:check`, `pnpm resource-policy:check`, `node --experimental-strip-types scripts/check-execution-boundaries.ts`.

#### Manual Verification

- If a development watcher is running, confirm it pushed the edit without error.

## ✅ Phase 2: Company resolution actions run in a Node module

The pinned request needs Node, and `convex/companyResolution.ts` also exports queries and mutations, so its actions must move before the resolver can use the pinned request. This phase only moves code; no behavior changes.

### Change Outline

```diff
 convex/
 ├── companyResolution.ts         # keeps queries, mutations and plain helpers (withWebsiteTimeout, preflightCompanyWithResolver, backfillRunCompanyWebsiteWithResolver)
+├── companyResolutionActions.ts  # "use node": search, preflight, ensureRunCompanyWebsite, revalidateRun, createPublicCompanyResolver, resolveWebsiteForCompany
 └── researchWorkflow.ts          # :97 internal.companyResolutionActions.revalidateRun
```

References that change:

| Kind | Files |
| --- | --- |
| Components | `start-research-page.tsx`, `research-composer-view.tsx`, `company-resolution-card.tsx`, `dossier-switcher.tsx` |
| Tests using `api`/`internal` | `start.test.tsx`, `dossier-switcher.test.tsx`, `workspace-shell-route.test.tsx`, `run-workspace-separation.test.ts`, `research-launch.test.ts` |
| Tests using string references | `company-preflight.test.ts` (`companyResolution:preflight`, `:search`), `company-website-enrichment.test.ts` (same) |

Plain helpers stay in `companyResolution.ts`, so tests importing them (`company-website-enrichment.test.ts`, `company-website-backfill.test.ts`, `company-preflight.test.ts`) do not change. `src/routeTree.gen.ts` regeneration and import-sort churn stay out of the commit.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run src/__tests__/convex/company-resolution src/__tests__/convex/research-runs/research-launch.test.ts src/__tests__/convex/research-runs/run-workspace-separation.test.ts src/__tests__/routes/start.test.tsx src/__tests__/routes/workspace-shell-route.test.tsx src/__tests__/components/workbench-shell/dossier-switcher.test.tsx`: unchanged results.
- [x] `pnpm typecheck` (components and backend), `node --experimental-strip-types scripts/check-execution-boundaries.ts`.

#### Manual Verification

- If a development watcher is running, confirm it pushed the edit, and that the regenerated API exposes `companyResolutionActions.*`.

## ✅ Phase 3: The resolver uses the pinned request and the `TECH.md` retry rule

Company search, preflight, revalidation, evidence retrieval and Sources preparation all reach SEC through `createSecCompanyResolver`. This phase hardens that one path; preflight and revalidation move to the index in Phase 7.

### Change Outline

The transport side: the resolver gets a `fetch` that builds a fresh guard for every request, because each attempt has its own deadline and attempt 2 starts at least 15 s after attempt 1.

```diff
 // convex/sources/pinnedSecRequest.ts
+/** The resolver's fetch. Each call builds its guard: deadlineAt = min(now + DEFAULT_SEC_TIMEOUT_MS, caller deadline);
+ *  on SecGrantRefused it waits retryAfter within that deadline and requests again. The caller's signal stays authoritative. */
+export function pinnedSecFetch(caller: { checkAuthority; signal; deadlineAt?; observeDispatch?; userAgent }): typeof globalThis.fetch

 // convex/integrations/sec.ts  createSecCompanyResolver
-  reserveRequest, retryPolicy          # the grant belongs to requestPinnedSec; the confirmed-response rule applies to every caller
-  recordAttempt → { shouldExecute }
+  recordAttempt → { shouldExecute, retryAt? }
   requestJson / retrieveDocumentHtml
-    retry immediately after TypeError, timeout, 429, 5xx
+    attempt 2 only after 408, 429, 500, 502, 503, 504, waiting until the retryAt returned by the failed settlement
   loadCompanyIndex
-    keyed on dependencies.fetch
+    shared; resetSecCompanyIndexCache() in tests
```

The retry rule keeps its existing owner. `nextPreparationAttempt` already computes the earliest retry time and `preparationFailureClass` already classifies 408, 429 and 5xx as `transient` and timeouts as `unknown`; this phase extracts the time computation and applies both to the other SEC calls:

```diff
 // convex/domain/sourcePreparationAuthority.ts
+export function earliestRetryAt(previous: Doc<"providerCalls">): number   # max(completedAt + PREPARATION_RECOVERY_COOLDOWN_MS, retryAfterAt)
 nextPreparationAttempt           # calls earliestRetryAt; preparation history, keys and explicit recovery unchanged
+  an SEC attempt after a transient failure: refused before earliestRetryAt(last), within one preparation too
+  (Exa and model retries keep today's rule)

 // convex/providerCalls.ts  recordAttempt, generic path
+  service "sec" without preparationId, attempt 2: attempt 1 under the same key must be transient (preparationFailureClass)
+    and now ≥ earliestRetryAt(attempt 1)
+  service "sec", transient failed settlement: returns retryAt = earliestRetryAt(settled receipt)

 // convex/execution/providerCallReceipts.ts  existingProviderAttempt
-  an expired started receipt is renewed unless it carries preparationId or missionId
+  an expired started SEC receipt becomes attempt_outcome_unknown with shouldExecute false

 // convex/execution/providerReceiptValidators.ts
 recordAttemptResultValidator    # + retryAt optional
```

The generic check applies only to SEC calls without `preparationId`, whose keys exclude the attempt (`integrations/sec.ts:414`); Sources preparation keeps its own history selection, keys and explicit recovery through `nextPreparationAttempt` (`providerCalls.ts:1055`). The adapters that reduce the result to `shouldExecute` forward `retryAt` (`companyResolution.ts:356`, `:1125`, `evidenceActions.ts:453`, `sources/preparationSec.ts`).

Callers pass `pinnedSecFetch`: search, preflight and revalidation (`companyResolutionActions.ts`), evidence retrieval (`evidenceActions.ts:446`, which today ignores a refused grant and drops status and `Retry-After`), and Sources preparation (`sources/preparationSec.ts`, whose own pinned steps are removed). Each keeps its user-agent rule. HTTP 403 stays a definitive failure (TDD Result contract).

Test fixtures move first. Tests that simulate SEC by replacing `globalThis.fetch` would reach the network once callers use `node:https`. Before the change, every test file that stubs `globalThis.fetch` for an SEC URL and runs one of these five callers moves to the shared external-boundary fixtures `src/__tests__/setup/public-dns.ts` and `src/__tests__/setup/framing-publisher.ts` (candidates found by search: `company-preflight.test.ts`, `company-website-enrichment.test.ts`, `research-launch.test.ts`, `sec-provenance-tracer.test.ts`, `source-captures.test.ts`, `phase-5-workflow.test.ts`, `source-review-fixture.test.ts`; `sec-adapter.test.ts` keeps its injected `fetch`). The moved tests must pass unchanged before the transport changes; the default suites stay offline.

Tests (RED first for each change on purpose, TDD table "Existing behavior that changes on purpose"):

- `provider-calls.test.ts`: the expired SEC receipt test at `:244` now expects `attempt_outcome_unknown` and no execution; SEC attempt 2 refused before its earliest retry time, after a timeout outcome and after a non-transient status, admitted after a confirmed 503 and its cooldown; a Sources supplement retry with its own key still follows `nextPreparationAttempt`; a preparation SEC attempt 2 is refused before the 15 s cooldown while an Exa preparation retry keeps today's timing.
- `sec-adapter.test.ts`: `:443` expects one dispatch after a timeout; 408 retried once; 501 not retried; shared company list across two `fetch` functions.
- Through a real caller (`company-preflight.test.ts`): a 503 followed by the cooldown dispatches attempt 2 under a fresh attempt deadline; a `Retry-After` longer than 15 s is honored; a redirect is refused; a refused grant waits and the request proceeds. Through evidence retrieval: receipts record status and `Retry-After`; a 403 fails without retry.
- Falsification: re-key the company cache on `fetch`; the shared-cache test must fail.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run --maxWorkers=2 src/__tests__/convex/integrations/sec-adapter.test.ts src/__tests__/convex/integrations/provider-calls.test.ts src/__tests__/convex/company-resolution src/__tests__/convex/research-runs/research-launch.test.ts src/__tests__/convex/evidence src/__tests__/convex/sources src/__tests__/convex/workflows/phase-5-workflow.test.ts src/__tests__/convex/e2e/source-review-fixture.test.ts`
- [x] `pnpm convex:check`, `pnpm resource-policy:check`.

#### Manual Verification

- If a development watcher is running, confirm it pushed the edit without error.

## ✅ Phase 4: One parser reads the recent file and annexes

The index needs one parser for both file shapes; the date lookup and evidence snapshot are rebuilt on it.

### Change Outline

```diff
 // convex/integrations/sec.ts
+export function parseSubmissionsFile(value, expected)   # TDD signature
+export function canonicalSecAccession(value): string | undefined   # 18-digit or dashed → dashed
 parseEvidenceSnapshot(value)       # rebuilt on parseSubmissionsFile
 secFilingPublicationTime(...)      # rebuilt; still undefined on a CIK mismatch
```

Tests in `sec-adapter.test.ts`:

- Characterization first: current results of `parseEvidenceSnapshot` and `secFilingPublicationTime`, including the CIK mismatch.
- RED: rows without `form` or `primaryDocument` columns give `filingsError` and keep the company (`:291`; `simulateSec` in `framing-publisher.ts:20` gains the columns).
- One case per parser guard: columns of different lengths, a missing required column, a malformed accession, conflicting dates for one accession, an annex name for another CIK, a recent-file root CIK mismatch (throws), an annex body (no `cik`).
- The annex fixture follows the shape documented in the research (SEC page plus three independent sources); it is not a live capture (see Phase 8).

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run src/__tests__/convex/integrations/sec-adapter.test.ts src/__tests__/convex/integrations/workbench-public-context.test.ts src/__tests__/convex/evidence`
- [x] `pnpm convex:check`. Passed again 2026-12-09 on the final tree.

## ✅ Phase 5: The index admits receipts and stores fetch records and rows; purge keeps fetch records

This phase creates the index storage, the `refresh_filing_index` receipt rules and the purge of their receipt link, tested through their own mutations before any caller writes a fetch record.

### Change Outline

```diff
 convex/
 ├── schema.ts                   # secFilingIndexRows, secFilingIndexFetches (TDD schema)
 ├── domain/documentDates.ts     # sec_field origin: fetchId optional
 ├── providerCalls.ts            # first statement of recordAttempt: refresh_filing_index → recordFilingIndexAttempt
+├── secFilingIndex.ts           # recordFilingIndexAttempt, recordFilingIndexFetch, fill, filingFacts
 ├── dossierPurge.ts             # providerCalls step (:290): clears providerCallId on the fetch record of a refresh_filing_index receipt (by_provider_call) before dropping it
 ├── resourcePolicy.ts           # CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES (4 MiB platform limit)
 └── src/lib/presentation/research-copy.ts   # :1022 operation label for refresh_filing_index
```

```text
recordFilingIndexAttempt   TDD pseudocode; three shapes from the TDD Contracts table;
                           attempt 2 through preparationFailureClass and earliestRetryAt (Phase 3);
                           an expired started receipt is attempt_outcome_unknown; browser_test checks called directly
recordFilingIndexFetch     TDD contract; CIK from the URL; replay → same fetchId
fill({ fetchId, rows })    keeps the greater (settledAt, fetchId) per accession;
                           hasTransactionRoom before each row, else schedules the rest
filingFacts(cik, accession) canonicalSecAccession, then by_cik_and_accession
```

Tests:

- `provider-calls.test.ts` through `recordAttempt`: admission and settlement per cause; mixed shapes refused; identical replay without write; contradictory settlement refused; framing-miss settlement carrying `missionId`; `browser_test` qualification refusal; attempt 2 rules.
- `sec-filing-index.test.ts` through the mutations: a fetch record for another CIK or scope refused; a chunk where every row replaces an existing one; rows beyond the remaining transaction room continue in a new job (a low `databaseQueries` limit passed through convex-test `transactionLimits`, which the project already sets up in `src/__tests__/setup/workbench.ts:48`; convex-test enforces limits only when given); the order pair wins regardless of job order; replay without change.
- Purge, in `sec-filing-index.test.ts`: a fetch record written by dossier A survives A's purge without `providerCallId`, and no receipt of A remains; `src/__tests__/convex/access/dossier-purge.test.ts` still passes. Phase 6 extends this scenario with a date recorded by dossier B.
- Fill jobs run to completion in each test, and the test asserts every job's outcome, because convex-test records a failed scheduled job without failing the test.
- Falsification: let `framing_miss` admit attempt 2; drop the order-pair comparison. Each must fail a test.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run src/__tests__/convex/integrations/provider-calls.test.ts src/__tests__/convex/integrations/sec-filing-index.test.ts src/__tests__/convex/access/dossier-purge.test.ts`
- [x] `pnpm convex:check`, `pnpm resource-policy:check`, `node --experimental-strip-types scripts/check-execution-boundaries.ts`.

#### Manual Verification

- If a development watcher is running, confirm it pushed the schema and indexes.

## ✅ Phase 6: Framing reads use the index and walk annexes on a miss

The first end-to-end use of the index: a framing read answers from it, or downloads and fills it.

### Change Outline

```diff
 convex/
+├── secFilingIndexActions.ts    # "use node": findSecFiling, private downloadAndRecord (TDD call tree)
 └── sourceCaptureActions.ts     # SEC date: filingFacts hit, else findSecFiling; date evidence carries fetchId
```

`downloadAndRecord` cuts rows into chunks of at most `CONVEX_MAX_ARRAY_VALUES` rows and `CONVEX_MAX_SCHEDULED_ARGUMENT_BYTES`, measured with `getConvexSize` on the whole argument `{ fetchId, rows }`, schedules one `fill` per chunk, and logs `sec_index_fill_unscheduled` with the fetch id when scheduling fails.

Tests in `sec-filing-index.test.ts` through `acquireWorkbenchSuppliedReference`, one per Result contract row: hit without a download; recent-file hit; annex walk with covering annexes first; parsed miss after the last annex; root CIK mismatch; malformed list; refused grant and 429 on an annex (`sec_rate_limit`); no time left before a dispatch; lost authority mid-walk; partial fill scheduling; an archive-path accession finds the dashed row; a scheduled `acquire_document` read with an empty index succeeds without a lease, and an interactive `read_public_context` miss without its lease is refused; dossier B records a date from a fetch record of dossier A, A is purged, and B's date still resolves to the fetch record. The Phase 1 characterization tests still pass.

Falsification: remove the root-CIK check; a test must fail.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run src/__tests__/convex/integrations/sec-filing-index.test.ts src/__tests__/convex/integrations/workbench-public-context.test.ts src/__tests__/convex/execution/workbench-framing-receipts.test.ts`
- [x] `pnpm convex:check`.

## ✅ Phase 7: Preflight and revalidation fill the index

Preflight becomes the first fill, so framing reads usually find the rows.

### Change Outline

```diff
 // convex/secFilingIndexActions.ts
+export async function refreshCompanyFilings(ctx, cik, cause: CompanyCause)   # recent file, up to two attempts, pinnedSecFetch grant wait
 // convex/companyResolutionActions.ts
 preflight       resolver.revalidate → revalidate(cik) backed by refreshCompanyFilings({ kind: "preflight", authUserId })
 revalidateRun   SEC fetch → refreshCompanyFilings({ kind: "revalidation", runId, executionGeneration }); simulation branch and return shape kept
 // convex/secFilingIndex.ts  recordFilingIndexAttempt
 filing_index_preflight: key scope must match getAuthUserId(ctx)
```

Tests:

- `company-preflight.test.ts`: an unauthenticated call is refused before any SEC request; an authenticated user without a visitor can search and preflight; two users preflighting one CIK get distinct receipts; a malformed filing list keeps the company; enrichment and persistence unchanged; the index has rows after preflight.
- `research-launch.test.ts:595` (fixtures moved in Phase 3): simulation branch and return shape unchanged; revalidation receipts use the run scope.
- `sec-provenance-tracer.test.ts:1325`: primary-document lookup still matches a persisted dashed accession.

### Validation

#### Automated Verification

- [x] `TMPDIR=/tmp pnpm exec vitest run src/__tests__/convex/company-resolution src/__tests__/convex/research-runs/research-launch.test.ts src/__tests__/convex/evidence src/__tests__/convex/integrations/sec-filing-index.test.ts`
- [x] `pnpm convex:check`.

## ✅ Phase 8: Reference documents describe the delivered behavior

### Change Outline

- `context/TECH.md:114`: the SEC filing date comes from the shared index and cites its fetch record.
- `context/TECH.md:280`: SEC requests use the pinned request, refuse redirects, and follow the retry rule with the persisted cooldown; SEC throttles with HTTP 403, a definitive failure.
- `docs/ROADMAP.md`: records the capability and the pending live verification.
- Search references and historical designs for the replaced resolver behavior (`globalThis.fetch`, followed redirects, timeout retries) and add dated supersession notes linking to `TECH.md`.

The live verification gate stays pending (TDD Scope): capturing a large-filer recent file and one annex, and one live preflight plus framing miss on the local backend, need an explicit mandate and are reported as unverified until then.

### Validation

#### Automated Verification

- [x] `pnpm docs:check`.
- [ ] Final checks, because the change spans the schema, `recordAttempt` and four components: `pnpm typecheck` (after the watcher or `pnpm convex:sync` regenerated the API), `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:duplication`, then `pnpm build` once. Passed 2026-12-08 except `pnpm test`: 4 regressions in suites outside the phase lists (`qualification-initial-fixtures`, `framed-research-control`) were fixed and pass; 5 tests in `conversation-capacity`, `operation-conformance`, `qualification-method-comparison` and `workbench-native-admission` fail identically on the base commit `b3ad3dba`; 2 `profile-recovery` tests time out only under full-suite load. `pnpm test:duplication` reports advisory repeats only.

#### Manual Verification

- [x] Read the changed `TECH.md` and `ROADMAP.md` passages for meaning, ownership and stale text. Done 2026-12-09 by a delegated oracle review at the user's request; its nine findings were applied (dedicated `SEC filing index` subsection, live-verification status linked to `docs/verification/2026-12-09-sec-filing-index-live-qualification.md`, supersession notes). The live verification gate is recorded in that report.

## ✅ Phase 9: Review corrections

The delegated review of Phases 1–7 (2026-12-08, verdict REQUEST CHANGES) led to the user decisions below. Where a decision contradicts an earlier phase or the Desired End State, the decision applies.

### Decisions

- **The filing list is downloaded only for admitted visitors.** Preflight stays open before admission. An anonymous preflight confirms identity, resolves the website and persists the preview, but neither downloads nor fills the index; `companyPreflights` records that the filing list was not indexed. When `confirmCompany` creates a dossier from such a preflight (right after the invitation code is accepted), it schedules the filing-list download and fill under a new `refresh_filing_index` receipt cause bound to the dossier, because the scheduled job no longer has the visitor's session. The job checks authority before I/O (dossier exists, company CIK matches), is idempotent per dossier, and follows the SEC retry rule. An admitted visitor's preflight downloads and fills as in Phase 7. A framing miss covers a citation made before the deferred download lands. This supersedes the Phase 7 behavior for anonymous preflights only.
- **Index downloads are technical work for every dossier.** No `refresh_filing_index` receipt consumes the dossier's reading allowance: `requireFramingProviderAllowance` stops counting `filing_index_framing_miss` downloads. Its check that at least one reading remains before a framing-miss download stays, because the document read that follows needs it. `qualificationCategory` classifies every `refresh_filing_index` receipt as `technical`. The exemption for receipts never dispatched is one rule shared by the live projection (`qualificationReceiptUsage`) and the lot reconciliation (`qualificationCampaigns.ts:886-898`). Tests that assumed the index lookup consumes a reading are rewritten: with a one-reading allowance the agent now reads the document. `context/TECH.md:114` replaces "lookup and body each consume one call" and drops the legacy-grant rule.
- **No legacy `sec_submissions` receipt compatibility.** Remove the shim at `secFilingIndex.ts:305-328` and its test at `workbench-public-context.test.ts:166`.
- **The date owner produces the model view of dates.** `convex/domain/documentDates.ts` owns one model-facing projection of document dates without `fetchId`, with its validator. Operation results that carry document dates are built through it, so a stored outcome equals what the model receives. Remove the special case in the generic serializer (`agentDefinition.ts:429-442`), `retainedDocumentDatesValidator`, `modelResultValidator` and its selector in `savedMaterialInspection.ts`. Persisted document dates keep `fetchId`. The legacy read wire's result fingerprint must stay unchanged; current wires' fingerprints may change and their profiles are regenerated through their owner. First count where document dates become operation results; if those paths share no single point, create it.
- **The annex walk only downloads annexes that can contain the filing.** An annex qualifies when its filing period covers the accession year or the following year (a late-December submission can carry a January filing date). A nonexistent accession costs the recent file plus at most the qualifying annexes. Annexes already indexed are not skipped, and accessions not found are not remembered.
- **`fill` keeps unchanged rows.** A row whose form, filing date and primary document are unchanged is not rewritten and keeps its original `fetchId`.

### Review findings fixed in this phase

- Default suites stay offline: `workbench-framing-receipts.test.ts:912-960` and `phase-5-workflow.test.ts` (DNS mock registered after the static `evidenceActions` import). One shared offline guard replaces the per-file copies.
- `recordAttempt` attempt-2 admission for `filing_index_preflight` and `filing_index_revalidation` is tested (timeout refused; 503 refused at `retryAt - 1`, admitted at `retryAt`; a longer `Retry-After` wins; settlement returns `retryAt`), then assembled once with the generic path.
- Remaining MEDIUM and LOW findings of the review: duplicated retry loop, transport flag in `downloadAndRecord`, two SEC timeout owners, identity string builders, dead resolver `revalidate`, redundant `fill` size check, `SecGrantRefused` without a typed code, clock-difference retry, out-of-range HTTP status, stale `getRunCompany` JSDoc, `resourcePolicy` source note, the `TECH.md` retry pointer, the workflow step rename, and the listed test gaps.

### Validation

#### Automated Verification

- [x] Focused suites for each corrected area, then the Phase 8 final checks again. Passed 2026-12-08 with external networking blocked (`unshare -rn`, loopback up): `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm docs:check`, `pnpm build`; `pnpm test` 4,050 of 4,057 passing, the 7 failures being the 5 that fail identically on `b3ad3dba`, the `profile-recovery` load timeout (10/10 when run alone), and the old offline-guard test, since rewritten for the loopback rule (113/113 with the local-runtime, local-convex-sync and benchmark suites). `pnpm test:duplication b3ad3dba` reports advisory repeats only. The shared offline guard refuses DNS and non-loopback sockets and admits loopback listeners and IPC paths.

#### Deploy notes

- Refresh input profiles (`modelConfigurationActions.refreshProfiles`) after deploying.
- Expired started SEC receipts now settle as `attempt_outcome_unknown`; an older action retrying across the deploy is refused.

## Open Questions

None.

Choices made here from TDD rules, not stated in the TDD itself: the grant wait moves into `pinnedSecFetch` because `reserveRequest` is removed; the retry rule reuses `preparationFailureClass` and the time computation extracted from `nextPreparationAttempt` instead of a new helper, and applies the cooldown to every SEC attempt, Sources preparation included, without changing Exa or model retries; the purge change moves into Phase 5 so no fetch record exists before purge handles it.
