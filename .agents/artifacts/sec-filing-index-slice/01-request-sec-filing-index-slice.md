---
type: request
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: "1458b90f0b16db7a2d1647cf99042063e32171ab"
---

# Original Request: SEC filing index slice

Implement the SEC filing index slice deferred from the framing v16 qualification corrections on 2026-12-03. Flow chosen by the user on 2026-12-08: research, then TDD, then structure outline, then implementation after explicit approval.

Desired result: one owner of SEC filing facts (`convex/secFilingIndex.ts`) holding one row per `(cik, accessionNumber)` with `form`, `filingDate`, `primaryDocument` and the provider receipt, filled from the company submissions file and, on a miss, the annexes whose year range covers the accession. A single fetching entry point `refreshSecFilingIndex(cik, cause)` under the provider operation `refresh_filing_index`, using the protected pinned transport extracted from `readPinnedPublisher`, for three causes: `preflight`, `revalidation` and `framing_miss`. Company preflight fills the index first; framing reads find it filled; a filing date never comes from a search estimate and stays `unknown` when not found. Sources discovery and the primary-document lookup stay unchanged, recorded as a follow-up.

The TDD must resolve the third-review findings before implementation:

- HIGH: one operation serves three authorities; `providerCalls` selects checks by operation name, so admission and settlement need mutually exclusive cause-specific shapes; the annex URL must be derived from a validated root snapshot and bound to the receipt key and input hash.
- HIGH: the fill payload cannot live on the receipt (1 MiB document limit); stage byte-bounded chunks or a storage object bound to the successful receipt; `fill` takes only the receipt ID and a cursor.
- HIGH: split the Node network path (refresh, transport) from the database runtime (lookup, fill).
- HIGH: per-step result contract: failure or unknown dispatch gives `filing: unknown`; rate limit defers; deadline, cancellation or stale generation stops; only a parsed miss advances; one attempt is counted per URL.
- MEDIUM: keep `observeDispatch` through the extracted transport; characterize headers, redirects, abort during body and dispatch outcome before extraction; keep each caller's SEC user-agent rule.
- MEDIUM: preflight derives the visitor from the authenticated principal, with distinct receipts per visitor.

Scope also includes hardening the legacy `createSecCompanyResolver`. If the user supplies the campaign ID of the later qualification they mentioned, its findings may join this batch; otherwise the scope stays as above.

Constraints: no paid or live qualification without a new explicit mandate; RPI artifacts are not committed; `PRODUCT.md` stays untouched; keep `src/routeTree.gen.ts` regeneration and import-sort churn out of commits.

## Source Pointers

- `.agents/artifacts/framing-v16-qualification-corrections/04-tdd-qualification-corrections.md`, sections "Deferred: SEC filing index slice" and "Scope" (file:line references dated 2026-12-03, likely stale)
- `.agents/artifacts/framing-v16-qualification-corrections/05-structure-outline-qualification-corrections.md` (phase and commit style)
- `.agents/artifacts/framing-v19-qualification-corrections/`
- `.agents/artifacts/workbench-model-contracts-and-transport/11-approved-scope-reconciliation.md`
- `convex/sourceCaptureActions.ts` (`readPinnedPublisher`), `convex/providerCalls.ts`, `convex/companyResolution.ts`, `convex/integrations/sec.ts`, `convex/resourcePolicy.ts`

## Superseded by the design (2026-12-08)

The current owner is [04-tdd-sec-filing-index-slice.md](04-tdd-sec-filing-index-slice.md); the text above is kept as the original request.

- Staging chunks and `fill(receiptId, cursor)`: replaced by fill jobs scheduled by the action after settlement; an incomplete index is completed on the next miss.
- Annexes "whose year range covers the accession": every listed annex may be read; the year only sets the order.
- "Framing reads find it filled": preflight starts the first fill; a read before its jobs run misses and refreshes.
