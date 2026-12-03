---
type: design-tdd
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "7c43a45377f4fc31db56690775acda4bebab20e1"
flow: tdd
---

# Framing v16 Qualification Corrections

Inputs: [request](01-request-qualification-corrections.md), [research](03-research-qualification-corrections.md). System Design approved 2026-12-03.

## System Design

Three independent corrections, settled one decision at a time:

| # | Correction | Status |
| --- | --- | --- |
| A | Relay request byte cap | Settled: remove |
| B | Document date provenance and validation | Settled |
| C | Non-blocking advisory channel and framing trigger | Settled |

### A. The relay forwards any request the backend sends

Today the evaluation relay counts the bytes of each request from the backend and throws `Input byte bound` above `relayRequestMaxBytes = 131_072`. It throws before the provider is called (`relay.mjs:270-274`, `resourcePolicy.ts:468`). Production has no such cap, so the relay fails a request that production would send.

```mermaid
flowchart LR
    Pi[Pi action] -->|POST body| Relay
    Relay -->|"> 128 KiB: refused_before_dispatch"| X[mission fails: request_invalid]
    Relay -->|"≤ 128 KiB"| Provider[OpenRouter]
```

The body is the model conversation. Its size depends on the context the backend sends. The real limit is the model's context capacity in tokens; the provider enforces it and returns a typed error. The relay buffers the body before reading the optional correlation header (`relay.mjs:266-280`), so an uncapped body could be sent by any local process. That exposure is accepted: the relay listens only on `127.0.0.1` (`relay.mjs:860`) and runs only during a local evaluation on the operator's machine, so a local process already has the operator's privileges.

**Sibling audit** on the same inference path:

| Boundary | Limit | Verdict |
| --- | --- | --- |
| Relay request | 131,072 bytes | No provider or platform source; blocks valid work |
| Relay response, non-streaming | `MODEL_NON_STREAMING_RESPONSE_MAX_BYTES` (1 MiB) | Keep: buffered non-SSE bodies, allowed by AGENTS.md |
| Relay response, SSE | none | Already correct |
| Production model fetch | none on request; 1 MiB on non-streaming responses | Already correct |
| Other outbound request caps (`convex/`, `scripts/`) | none found | — |

**Decided: remove the cap.** Delete `relayRequestMaxBytes` from `TOOLING_POLICY` and the check in `relay.mjs`. Rejected: a byte cap derived from tokens (substitutes one quantity for another) and a larger arbitrary cap.

Regression: a request body above 131,072 bytes reaches the controlled upstream and settles normally.

Review 2026-12-03: an external reviewer asked for caller admission before buffering. Rejected for the loopback-only reason above.

### B. Dates keep their real origin and are validated in one place

Every ingress turns a provider value into `DateEvidence`, which `documentDates()` reconciles per role (publication, filing, event). Five defects break this today:

```mermaid
flowchart LR
    ES[Exa search publishedDate] -->|"bare Date.parse (B1)"| Lead[lead publishedAt]
    Lead -->|"SEC URL: labelled sec_field/filingDate (B2)"| R[documentDates]
    EC[Exa Contents publishedDate] -.->|"dropped (B5)"| R
    SEC[SEC submissions] --> R
    HTML[HTML metadata] --> R
    Text[document text] -->|"datelines anywhere, few variants (B4)"| R
    R -->|"day vs instant by string prefix (B3)"| Out[status + alias]
```

| # | Change | Owner |
| --- | --- | --- |
| B1 | One strict parser for provider date strings: `YYYY-MM-DD` gives a day; an ISO instant needs `Z` or an explicit offset; anything else is unknown. Exa search and SEC discovery call it instead of `Date.parse`. | `documentDates.ts` |
| B2 | A search date on an SEC URL stops posing as an SEC field; the official filing date comes from SEC filing facts. Decided below. | `workbenchPublicContextActions.ts` (`framingReading`), `workbenchPublicContext.ts` (`framingSecReadInput`) |
| B3 | A day agrees with an instant when the instant falls on that calendar day in some real UTC offset (−12:00 to +14:00). Instants still compare by epoch; days still compare by value. Precision survives: a day is never turned into a midnight instant for comparison (today `unambiguousDocumentTime` and `recordedDocumentDate`, `documentDates.ts:152-175`, convert between the two). | `documentDates.ts` (`group`) |
| B4 | Only the first wire dateline in the text counts as the document's own; quoted older releases are ignored. Grammars accept `Sept.`, runs of whitespace and line breaks inside `GLOBE NEWSWIRE` and `BUSINESS WIRE`. | `documentDates.ts` (`forms`) |
| B5 | When Exa Contents returns `publishedDate` for the matched URL, it enters reconciliation as `metadata` evidence (B1 parser). | `sourceCaptureActions.ts` (~1310) |

Each change gets a regression at the existing seams: pure cases in `document-dates.test.ts`, ingress cases in `workbench-public-context.test.ts`. `documentDates` is shared with Sources (`sourceRetrievalPolicy.ts:28-84`), so B1 and B3 also get one Sources-side regression.

**Decision B2: where does an SEC filing date come from?**

Today, for a confirmed SEC URL, `framingReading` labels any `publishedAt` as `sec_field / filingDate`, and `framingSecReadInput` skips the SEC submissions lookup when `publishedAt` is set. A search estimate therefore becomes an "SEC" filing date. The submissions lookup costs one reading from the dossier's public-context allowance (test: "two readings account for both SEC requests").

User direction: the official SEC filing date wins whenever it is available. The search estimate stays as `publication / metadata`.

**The allowance counts provider calls, not documents.** `run.publicContextAllowance = { searches, readings }` is pinned per dossier from `WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE` (`workbenchPublicContext.ts:84-101,227`). In qualification, `readings = min(lot acquisition allocation, scenario limit)` (`:268-277`). `providerCalls.ts:1024-1043` counts every `framing_context_read` call against `readings`, whatever the service:

| Call | Service | Price | Counted as a reading |
| --- | --- | --- | --- |
| Exa Contents (document text) | Exa | paid | yes |
| SEC filing HTML (document text) | SEC | free | yes |
| SEC submissions JSON (filing-date metadata) | SEC | free | **yes**: one SEC document costs two readings |

SEC load already has its own control: `reserveSecRateLimit` (`companyResolution.ts:1101`).

**No cache exists.** `acquireWorkbenchSuppliedReference` (`sourceCaptureActions.ts:1139-1170`) fetches `data.sec.gov/submissions/CIK….json` for each read, keeps one accession's date, and discards the rest. That file is per company and lists every recent filing with its `filingDate`. Company resolution fetches the same file at revalidation (`companyResolution.ts:1129`) and keeps only a filing count (`evidenceAvailabilityEvaluations`).

**Decided B2.**

- **B2a. The SEC filing-facts lookup is metadata, outside `readings`.** Skipping the check at admission is not enough: the counter takes every `providerCalls` row of operation `framing_context_read` for the run (`providerCalls.ts:1031-1039`), and the submissions call uses that same operation (`sourceCaptureActions.ts:1144-1150`). The lookup gets its own provider operation, so it is neither admitted against nor counted in `readings`. `reserveSecRateLimit` still governs it. `context/TECH.md` records the allowance change. Regression: a cache miss with one reading left succeeds and reads the filing; a second document is then refused.
- **B2b. A shared table of SEC filing facts**, keyed by `(cik, accessionNumber)`, holds `form`, `filingDate`, `fetchedAt` and the provider receipt. An accession's filing date never changes, so a hit is always valid and needs no refresh.
  - Lookup order: the table first. On a miss, fetch the company submissions file and upsert its `filings.recent` entries in bounded batches (large filers list thousands).
  - If the accession is still missing, inspect every `filings.files` annex whose `filingFrom`/`filingTo` range intersects the accession year (`…-24-…` → 2024), in order, until a match; upsert each fetched annex the same way.
  - Concurrent misses can each call the SEC; the upsert is idempotent on the key, so the table never holds duplicates. "Once" means once per miss, not once globally.
  - If the accession is still missing, `filing` stays `unknown`. A search estimate never fills it.
- **Annex authorization.** Today admission reconstructs only the filing URL and the company submissions URL for a confirmed SEC read (`workbenchPublicContext.ts:58-68`), and enforces the input hash (`providerCalls.ts:635`). An annex request is admitted only for an annex name listed by the already validated submissions response of the same CIK, bound to the active attempt, with the existing cancellation, receipt and stale-result checks before I/O and before persistence. A rate reservation never authorizes a call.

```mermaid
flowchart TD
    Read[confirmed SEC read] --> T{table has accession?}
    T -->|yes| D[filing date: sec_field]
    T -->|no| F[fetch CIK submissions, upsert recent in batches]
    F --> T2{found?}
    T2 -->|yes| D
    T2 -->|no| A[fetch each annex intersecting accession year, upsert]
    A --> T3{found?}
    T3 -->|yes| D
    T3 -->|no| U[filing: unknown]
```

Search `publishedDate` on an SEC URL → `publication / metadata (publishedAt)`, never `sec_field`.

### C. A successful operation can carry advisories the model reads and the analyst never sees

Today an operation either succeeds (`{ kind: "success", valueJson, progressKeys? }`) or is refused with a code. The model sees `{"kind":"success","value":…}` (`agentDefinition.ts:371`). No success can carry a warning.

Decisions, in order: C1 where advisories live → C2 how the rule text is attached → C3 how the framing trigger gathers leads and reads → C4 repeat suppression and versioning.

**Decided C1: a shared envelope field** on success outcomes. Rejected: an advisory inside each operation's value, because it changes every adopting operation's fingerprint and mixes advisories with adopted state. `operationResultKey` hashes only the value schema (`operationResults.ts:115-121`), so fingerprints stay unchanged. Stored outcomes gain an optional field (`tableValidators.ts:506,515`).

**Decided C2: resolve the rule at render.** The rule moves to `agent-skills/workbench-framing/references/event-chronology.md`, linked from `SKILL.md` and packaged by `pnpm agent-skills:sync`. The agent definition maps `code → method path`. `modelOperationOutcome` reads that file from the bound package through `skillResource` and appends it. `skillResource` accepts only the package's absolute paths (`agentSkills.ts:30-34`), so the mapped path resolves from the bound skill directory, as `read_skill` already does for relative annex paths. A definition test fails CI when a mapped path is missing, and a render test shows a stored outcome rendering the same under its original definition after a newer package exists. Rejected:

- copying the text into each advisory: redundant, because the package is pinned;
- sending the path only: the model may skip the read.

```ts
// agent definition
advisoryMethods: { unread_competing_leads: "references/event-chronology.md" }

// stored outcome
{ kind: "success", valueJson, progressKeys?, advisories?: [{ code, factsJson }] }

// rendered tool result
{ "kind": "success", "value": {…},
  "advisories": [{ "code": "unread_competing_leads", "facts": {…},
                   "method": "<text of event-chronology.md from the bound package>" }] }
```

**Decided C3: the save reads the journal.** The candidate save (`prepareUncertainFraming`, `framingProvenance.ts:880`) runs in the save mutation. It knows `mission`, `messageId` and the cited references, but not the list of leads returned in the turn (research §6).

The journal already holds that list. Search and read requests are rows of `agentOperationRequests`, indexed `by_mission_and_input_kind` (`tableValidators.ts:531`):

- adopted `search_public_context` outcomes carry each lead's URL, title and `publishedAt | null`;
- adopted `read_public_context` / `acquire_document` outcomes carry each reading's URL and `DocumentDates`.

The save reads adopted searches and reads under the active message authority, and a pure domain function compares them. Rejected: a leads ledger (a new table and a second write on two paths) and computing in the Pi action (outside the transaction, not authoritative).

- **Scope.** Rows belong to the active message through the owning resolvers, never through `input.messageId` alone: acquisition derives its message from the pinned cause (`workbenchPublicContext.ts:167-169`). Candidates carried forward keep references from earlier turns (`framingProvenance.ts:944-960`); their documents are resolved through the existing reference resolver. Leads are joined to readings by the canonical URL selected for each request. The scope stays the active message, not the whole mission: leads from searches on other questions are not competitors for this event.
- **Never blocking.** The index selects only mission and input kind (`tableValidators.ts:531`); refused requests and retained-material reads are not bounded by the provider allowance. The read is therefore bounded, selects adopted rows only, and when the bound is reached the save emits no advisory and succeeds. The query shape and the bound's source are a Program Design decision; the bound must derive from an owned policy, not a new literal.

```text
competingLeadFacts(leads, readings, candidates)
  date(doc) := filing if known, else publication if known, else undated   // never event
  latest    := max date(doc) over the candidates' cited documents, or null
  join leads to readings by canonical URL; a read lead is judged by its reading
  (a) lead not read AND (latest = null OR publishedAt unknown OR newer(publishedAt, latest))
  (b) reading not cited AND date known AND (latest = null OR newer(date, latest))
  newer(x, y) := x is later than y in every offset from −12:00 to +14:00 (B3 precision; no numeric alias)
  → facts { latestCandidate: latest, leads: [{ url, title, publishedAt | null, reason }] }
  → no facts: no advisory
```

| Case | Result |
| --- | --- |
| Unread lead, no date | Advised, reason `undated` |
| Lead without date, then read | Judged by the reading's `DocumentDates` |
| Uncited reading, date `unknown` or `conflict` | No advisory: the model has the text and the system has no date fact to oppose |
| Some candidates undated | `latest` uses the dated ones only |
| No candidate dated | `latestCandidate: null`; every unread lead and every dated uncited reading is advised |

The comparison date is the date a document was made public. The official SEC filing date comes first, because B2 keeps a search estimate on an SEC URL as `publication` and the official date as `filing` (`sourceRetrievalPolicy.ts:41-50`); taking publication first would let the estimate override the official date. Other documents have no filing date and use publication. Event dates never enter. `conflict` counts as undated.

**Versioning (follows the existing convention).** A new package `research-methods-v8` adds `references/event-chronology.md`. A new definition `workbenchV17Definition` extends v16, binds v8 and declares `advisoryMethods`. A trigger runs only when the mission's definition maps its code, so missions pinned to v16 or earlier keep their behavior and package.

**Decided C4: once per mission.** An adopted outcome is journaled, so replay returns the stored advisory unchanged; suppression applies only when a new save computes facts. The facts key hashes the facts exactly as rendered (each lead's URL, title, date and reason, and `latestCandidate`), so a changed date produces a new key. The save looks the key up directly by `(mission, code, factsKey)` through an index, never by scanning earlier saves; the storage shape is a Program Design decision. Scope note (verified in PD1): a mission is one conversation turn, so "once per mission" means once per turn. Across turns, C3 facts come only from that turn's own searches and reads, so a later turn advises only leads it returned itself. The Pi session is per conversation (`piSession.ts:11-28`), so earlier turns' advisories stay in the model's history until compaction. Known limit: Pi may compact history (`piMission.ts:1161`), so once per mission guarantees delivery, not continued visibility; the method itself remains in the bound skill. Rejected: once per analyst message (repeats facts the model already weighed) and no suppression (noise on every save).

### Cross-decision consistency

| Interaction | Check |
| --- | --- |
| B2 (estimate = publication, official = filing) × C3 date choice | C3 takes filing first; the estimate never outranks the official date |
| B2a (outside `readings`) × allowance counter | Distinct provider operation, so neither admitted against nor counted |
| B3 (day/instant agreement) × C3 `newer` | `newer` uses the same offset range; evidence B3 calls equal is never newer |
| B1 strict parser × lead `publishedAt` | An invalid lead date is unknown, so the lead is advised as undated, never silently ordered |
| C1 (outside the value) × C4 replay | The adopted outcome is journaled; replay renders the stored facts with the method from the mission's pinned package |
| C3 bounded read × "never blocking" | Bound reached → no advisory, save succeeds |
| C3 scope (active message) × C4 (once per mission) | Facts are per message; suppression only skips an identical rendered fact set |
| C2/C4 versioning × existing missions | Trigger runs only where the definition maps the code; v16 and earlier unchanged |

## Program Design

Decisions, in order: PD1 bounded journal read → **PD2 advisory key storage** → PD3 SEC filing-facts table and metadata operation → PD4 file tree, signatures and test seams.

**Decided PD1: existing index, nested query with limits.**

Facts verified in code:

- The save runs in a mutation (`framingCore.ts:241`, `prepareWorkbenchFraming(ctx: MutationCtx)`), which calls `prepareUncertainFraming` (`:465`).
- The authority filter already exists: `framingObservationRefusal(observation, authority)` (`workbenchContracts.ts:363-405`) accepts only completed, adopted, successful rows of the same run, mission, message cause and `instructionVersion`.
- No index selects `instructionVersion`; `by_mission_and_input_kind` (`tableValidators.ts:531`) scans every row of the kind in the mission, refused ones included.
- Convex 1.51 (installed) lets a mutation call a nested query with a third argument `transactionLimits` (`bytesRead`, `documentsRead`, …) that only tightens the caller's limits; a failed nested call can be caught and leaves the caller's headroom (`convex/_generated/ai/guidelines.md:29,171-180`). The repo does not use it yet.
- Precedent: `savedMaterial.ts:381-388` already iterates a run's `read_public_context` rows without a bound.
- A mission belongs to one conversation turn (`missions.ts:202-215`, `conversationTurnId`). A turn starts at `instructionVersion: 1` (`conversations.ts:361`) and increments only when the analyst steers the active turn (`conversations.ts:250-253,880-883`). So `by_mission_and_input_kind` already scans one turn; the narrow index only removes rows from before a mid-turn steering message.

| | 1. Narrow index + nested query with limits | 2. Existing index + nested query with limits (**decided**) | 3. `.take(n)` |
| --- | --- | --- | --- |
| Rows scanned | the turn's searches and reads since the last steering message | the turn's searches and reads (one mission = one turn) | the first `n` rows |
| Never blocking | yes: a limit breach is caught, no advisory, the save continues | yes, same mechanism | no guarantee on bytes; truncation silently drops leads |
| Schema | one index `["missionId", "input.kind", "instructionVersion"]` | none | none |
| Limit source | a named reservation in `resourcePolicy.ts`, defined as headroom left to the save under Convex's transaction limits | same | `n` has no source: refused and retained reads are outside the allowance |


**Decision PD2: where does the save find an earlier identical advisory?** The save operation is `adjust_framing` (`workbenchContracts.ts:492`). Its adopted outcomes for the mission already carry `advisories: [{ code, factsJson }]` (C1).

| | 1. Read the turn's earlier saves in the same nested query (recommended) | 2. Dedicated advisory table |
| --- | --- | --- |
| How | The PD1 nested query also reads `adjust_framing` rows via `by_mission_and_input_kind`, hashes each stored `factsJson`, and compares | A table `(missionId, code, factsKey)` with an index, written when an advisory is attached |
| New state | none beyond C1 | a table, an index and a second write |
| Bound | one turn's saves, under the same `transactionLimits`; a breach means no advisory | direct lookup |
| Single source | the journaled outcome is the record | the table duplicates what the outcome holds |


## Patterns to Follow

- Relay tests drive the real relay against a controlled upstream: `src/__tests__/config/workbench-relay.test.mjs` (e.g. SSE above 1 MiB, line ~908).

## Scope

- Out of scope: CCC q2 question partition; refusal messages that restate method fragments; a system-computed recency order; new paid runs.
