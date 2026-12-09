---
type: design-tdd
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "7c43a45377f4fc31db56690775acda4bebab20e1"
flow: tdd
---

# Framing v16 Qualification Corrections

Inputs: [request](01-request-qualification-corrections.md), [research](03-research-qualification-corrections.md). System Design approved 2026-12-03; Program Design approved 2026-12-03 (outline requested).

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
| B1 | One strict parser for provider date strings: `YYYY-MM-DD` gives a day; an ISO instant needs `Z` or an explicit offset; anything else is unknown. Exa search and SEC discovery call it instead of `Date.parse`. Its structured result (`value`, `precision`) travels with the lead and the reading to `documentDates`; today the lead carries only `publishedAt?: number` (`exa.ts:410`), which erases the day/midnight distinction. Numeric aliases stay for existing consumers. | `documentDates.ts` |
| B2 | A search date on an SEC URL stops posing as an SEC field; the official filing date comes from SEC filing facts. Decided below. | `workbenchPublicContextActions.ts` (`framingReading`), `workbenchPublicContext.ts` (`framingSecReadInput`) |
| B3 | A day agrees with an instant when the instant falls on that calendar day in some real UTC offset (−12:00 to +14:00). Instants still compare by epoch; days still compare by value. Precision survives: a day is never turned into a midnight instant for comparison (today `unambiguousDocumentTime` and `recordedDocumentDate`, `documentDates.ts:152-175`, convert between the two). | `documentDates.ts` (`group`) |
| B4 | Only the first wire dateline in the text counts as the document's own; quoted older releases are ignored. Grammars accept `Sept.`, runs of whitespace and line breaks inside `GLOBE NEWSWIRE` and `BUSINESS WIRE`. | `documentDates.ts` (`forms`) |
| B5 | When Exa Contents returns `publishedDate` for the matched URL, it enters reconciliation as `metadata` evidence (B1 parser). The client contract declares the optional field (today absent, `exa.ts:30-34`) and the response validator checks it. | `sourceCaptureActions.ts` (~1310) |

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

**Superseded on 2026-12-03 for allowance accounting.** The later decision retains each existing dossier or qualification grant in its original unit and exempts direct SEC filing requests in new ordinary dossiers from the fixed reading count within the authorized mission time and SEC request rate. The earlier B2a and PD3a proposals below describe the previous design. SEC date provenance and best-effort metadata handling remain applicable.

**Decided B2.**

- **B2a. SEC authority (revised 2026-12-03).** The user approved direct SEC filing reads within mission time and SEC request rate for new ordinary dossiers. The submissions lookup and filing body each emit a separate read receipt, independent of the ordinary reading count. Existing dossiers and qualification lots retain the units of their original grants. A one-call qualification grant can therefore stop after the submissions lookup.
- **B2 in this batch (split decided 2026-12-03).** A confirmed SEC read keeps its own submissions lookup, as today: no cache, the existing pinned transport (`readPinnedPublisher`, `sourceCaptureActions.ts:1038-1110`), one lookup per read. The lookup runs whenever the URL is a confirmed SEC filing, whatever `publishedAt` says (today it is skipped when `publishedAt` is set, `workbenchPublicContext.ts:58-68`). The filing date comes only from `filings.recent` (`secFilingPublicationTime`, `sec.ts:379-397`) with the accession normalized once (M1); an accession absent from `filings.recent` leaves `filing: unknown`. Annexes, the shared cache and the single SEC owner move to the SEC filing index slice (see "Deferred").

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
  date(doc)  := filing if known, else publication if known, else undated   // never event; structured evidence, never a numeric alias
  dated      := the candidates' cited documents with a known date (may be empty)
  join leads to readings by canonical URL; a read lead is judged by its reading
  (a) lead not read AND (dated = ∅ OR publishedAt unknown OR ∀ d ∈ dated: newer(publishedAt, date(d)))
  (b) reading not cited AND date known AND (dated = ∅ OR ∀ d ∈ dated: newer(date, date(d)))
  newer(x, y) := x is later than y in every offset from −12:00 to +14:00 (B3 precision)
  → facts { candidateDates: sorted distinct date(d), leads: sorted by url, distinct [{ url, title, publishedAt | null, reason }] }
  → no facts: no advisory
```

| Case | Result |
| --- | --- |
| Unread lead, no date | Advised, reason `undated` |
| Lead without date, then read | Judged by the reading's `DocumentDates` |
| Uncited reading, date `unknown` or `conflict` | No advisory: the model has the text and the system has no date fact to oppose |
| Some candidates undated | Compared with the dated ones only |
| Two dated candidates neither newer than the other (a day and an instant) | A lead must be newer than both; no single "latest" is invented |
| No candidate dated | `candidateDates: []`; every unread lead and every dated uncited reading is advised |

The comparison date is the date a document was made public. The official SEC filing date comes first, because B2 keeps a search estimate on an SEC URL as `publication` and the official date as `filing` (`sourceRetrievalPolicy.ts:41-50`); taking publication first would let the estimate override the official date. Other documents have no filing date and use publication. Event dates never enter. `conflict` counts as undated.

**Versioning (follows the existing convention).** A new package `research-methods-v8` adds `references/event-chronology.md`; `pnpm agent-skills:sync` defaults to `research-methods-v7` (`sync-agent-skills.ts:28`) and refuses to change an existing package (`:127`), so the generation and freshness-check target becomes v8 and v7 stays byte-identical. A new definition `workbenchV17Definition` extends v16, binds v8 and declares `advisoryMethods`. It is activated by registration: the active catalogue (`agentCatalog.ts:58`), `currentVersions` in the authority catalogue (`agentAuthorityCatalog.ts:140`), and v16 moved to the historical definitions (`agentCatalog.ts:185-190`) with its existing authority; the conformance assertion moves from 16 to 17 (`operation-conformance.test.ts:372`). A trigger runs only when the mission's definition maps its code, so missions pinned to v16 or earlier keep their behavior and package.

**Decided C4: once per mission.** An adopted outcome is journaled, so replay returns the stored advisory unchanged; suppression applies only when a new save computes facts. The facts key hashes the canonical facts exactly as rendered (leads sorted by URL and deduplicated, each with title, date and reason, and the sorted `candidateDates`), so a changed date produces a new key and reordering never does. The save compares the key with the advisories stored on the turn's earlier `adjust_framing` outcomes, inside the PD1 limited nested query (PD2). Scope note (verified in PD1): a mission is one conversation turn, so "once per mission" means once per turn. Across turns, C3 facts come only from that turn's own searches and reads, so a later turn advises only leads it returned itself. The Pi session is per conversation (`piSession.ts:11-28`), so earlier turns' advisories stay in the model's history until compaction. Known limit: Pi may compact history (`piMission.ts:1161`), so once per mission guarantees delivery, not continued visibility; the method itself remains in the bound skill. Rejected: once per analyst message (repeats facts the model already weighed) and no suppression (noise on every save).

### Cross-decision consistency

| Interaction | Check |
| --- | --- |
| B2 (estimate = publication, official = filing) × C3 date choice | C3 takes filing first; the estimate never outranks the official date |
| B2a (outside `readings`) × allowance counter | Only confirmed SEC steps on newly authorized ordinary dossiers bypass the ordinary reading count |
| B3 (day/instant agreement) × C3 `newer` | `newer` uses the same offset range; evidence B3 calls equal is never newer |
| B1 strict parser × lead `publishedAt` | An invalid lead date is unknown, so the lead is advised as undated, never silently ordered |
| C1 (outside the value) × C4 replay | The adopted outcome is journaled; replay renders the stored facts with the method from the mission's pinned package |
| C3 bounded read × "never blocking" | Bound reached → no advisory, save succeeds |
| C3 scope (active message) × C4 (once per mission) | Facts are per message; suppression only skips an identical rendered fact set |
| C2/C4 versioning × existing missions | Trigger runs only where the definition maps the code; v16 and earlier unchanged |
| B2 split × B2a allowance | existing grants count both requests; the new ordinary-dossier rule counts neither |
| B2 split × D2 best effort | a failed or unknown lookup leaves `filing: unknown` and the body is still read; rate limit defers; deadline, cancellation, stale stop |

## Program Design

Decisions, in order: PD1 bounded journal read → PD2 advisory key storage → PD3a SEC metadata operation (PD3b deferred) → **PD4** file tree, signatures and test seams → **PD5 review decisions (D1–D4, M6)**.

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

Limit derivation (review 2026-12-03): a nested query's reads count against the parent even when it fails and is caught (`convex-test` `transactionMetrics.js:71-80`; child limits are offset by the parent's usage, `:218-226`). The child limit is therefore Convex's global per-transaction limit minus the save's own measured reads and writes (before and after the call), so a caught breach always leaves the save able to finish. Whether the runtime exposes the parent's current usage is unverified; the design does not rely on it. The value is derived and measured on a representative frozen turn (full journal documents, including `valueJson` and rows later rejected by the authority filter), not chosen.


**Decided PD2: read the turn's earlier saves in the same nested query.** The save operation is `adjust_framing` (`workbenchContracts.ts:492`). Its adopted outcomes for the mission already carry `advisories: [{ code, factsJson }]` (C1).

| | 1. Read the turn's earlier saves in the same nested query (**decided**) | 2. Dedicated advisory table |
| --- | --- | --- |
| How | The PD1 nested query also reads `adjust_framing` rows via `by_mission_and_input_kind`, hashes each stored `factsJson`, and compares | A table `(missionId, code, factsKey)` with an index, written when an advisory is attached |
| New state | none beyond C1 | a table, an index and a second write |
| Bound | one turn's saves, under the same `transactionLimits`; a breach means no advisory | direct lookup |
| Single source | the journaled outcome is the record | the table duplicates what the outcome holds |


**PD3a, revised 2026-12-03.** Classify the two new SEC attempts as `framing_context_read` with distinct steps. Pin the ordinary-dossier exemption at creation. The same submission step and operation key identify a retained attempt on replay. A read-only check found zero local receipts for the intermediate metadata identity, which never shipped on a branch. No separate compatibility path or data migration is needed.

**PD4: file tree, signatures and test seams.**

Execution paths verified: `adjust_framing` saves through `execute` (action → `internal.framing.applyFromWorkbench`) and `executeInTransaction`; both reach `applyFromWorkbenchInTx` (`framingCore.ts:579-587`) and return through `framingOperationResult` (`workbenchAgentOperations.ts:101-111`). The trigger therefore lives on that shared path. Success envelopes have two validators: `commonOperationSuccessValidator` (`operationContracts.ts:13-17`) and per-agent `schema.success` (`agentSchemas.ts:65-67`). `convex-test` 0.0.62 implements `transactionLimits` (`node_modules/convex-test/dist/transactionMetrics.js`), so the never-blocking path is testable.

```text
scripts/evaluations/workbench-browser/relay.mjs        A   drop the input byte check
convex/resourcePolicy.ts                                A   drop relayRequestMaxBytes
                                                        PD1 + ADVISORY_READ_LIMITS { documentsRead, bytesRead }: Convex global limits minus the save's measured work
convex/domain/documentDates.ts                          B1 parseProviderDate; B3 group(); B4 forms(); newer()
convex/integrations/exa.ts, exaSearchClient.ts          B1 call parseProviderDate; lead carries structured date evidence; Contents type gains publishedDate
convex/sourceDiscoveryActions.ts, integrations/sec.ts   B1 call parseProviderDate
convex/workbenchPublicContextActions.ts                 B2 framingReading: search date stays publication/metadata
convex/workbenchPublicContext.ts                        B2 framingSecReadInput: lookup never skipped for a confirmed SEC filing
convex/sourceCaptureActions.ts                          B2 submissions lookup under framing_context_read with step sec_submissions, D2 outcomes; B5 Contents date as metadata
convex/integrations/sec.ts                              M1 accession normalized once for the recent-filings match
convex/providerCalls.ts, execution/providerCallReceipts.ts  PD3a retain both SEC step receipts and recognize historical identities; audit each framing_context_read use by purpose (no global rename)
convex/execution/operationContracts.ts, agentSchemas.ts C1 optional advisories on success
convex/execution/operationResults.ts                    C1 operationSuccess(..., { advisories })
convex/execution/agentDefinition.ts                     C2 advisoryMethods; modelOperationOutcome appends method
convex/domain/framingAdvisories.ts (new)                C3 competingLeadFacts (pure), factsKey
convex/framingAdvisories.ts (new)                       PD1/PD2 internalQuery competingLeadAdvisory
convex/domain/framingCore.ts                            C3 applyFromWorkbenchInTx calls the nested query when the definition maps the code
convex/domain/workbenchAgentOperations.ts               C1 framingOperationResult carries advisories
convex/domain/workbenchAgent.ts                         C4 workbenchV17Definition (research-methods-v8, advisoryMethods)
convex/execution/agentCatalog.ts                        C4 register v17 as active; v16 joins historical definitions
convex/execution/agentAuthorityCatalog.ts               C4 currentVersions.workbench_v1 → v17; v16 authority kept
scripts/sync-agent-skills.ts, package.json              C2 generation and check target research-methods-v8; v7 unchanged
convex/integrations/exaContentsClient.ts                B5 validate optional publishedDate
agent-skills/workbench-framing/references/event-chronology.md (new) + SKILL.md link     C2
convex/integrations/agentSkillPackages.json             C2 regenerated by pnpm agent-skills:sync
context/TECH.md                                         B2a creation-time SEC authority and receipt accounting
```

```ts
// documentDates.ts
export function parseProviderDate(raw: string): { value: string; precision: "day" | "instant" } | undefined
export function providerDateEvidence(raw: string, kind, origin): DateEvidence | undefined // ingress helper; numeric alias derived from it, never the reverse
export function newer(a: DateEvidence, b: DateEvidence): boolean // later in every offset −12:00..+14:00

// domain/framingAdvisories.ts (pure)
export function competingLeadFacts(input: {
  leads: { url: string; title: string; publishedAt: DateEvidence | null }[];
  readings: { url: string; dates: DocumentDates }[];
  cited: { url: string; dates: DocumentDates }[];
}): CompetingLeadFacts | undefined
export function advisoryFactsKey(code: string, facts: CompetingLeadFacts): string

// framingAdvisories.ts — called as ctx.runQuery(ref, args, { transactionLimits: ADVISORY_READ_LIMITS }) in try/catch
export const competingLeadAdvisory = internalQuery({ args: { missionId, requestId, messageId, instructionVersion, cited }, … })
// → { code: "unread_competing_leads", factsJson } | null; null also when an identical key exists on an earlier adjust_framing outcome (PD2)

```

Test seams, RED first, one boundary each:

| Behavior | Seam | Negative and boundary cases |
| --- | --- | --- |
| A: body above 131,072 bytes settles | `src/__tests__/config/workbench-relay.test.mjs` (real relay, controlled upstream) | upstream receives the intact body once; an upstream rejection is preserved |
| B1, B3, B4, `newer` | `src/__tests__/convex/integrations/document-dates.test.ts` (pure, combinatorial) | invalid calendar, zone-free instant, midnight instant vs day, offsets −12:00 and +14:00, quoted older dateline |
| B1/B3 through consumers | `src/__tests__/convex/sources/documentary-control-recovery.test.ts` (capture metadata, ~760); saved material reconstructed from legacy numeric aliases | day and midnight instant stay distinct end to end |
| B5 | `workbench-public-context.test.ts` through acquisition | exact URL match, invalid date, ambiguous match |
| B2 lookup always runs for a confirmed SEC filing, search date stays publication, PD3a allowance (new ordinary dossier: lookup and body succeed, next ordinary reading remains available; historic one-call grant: body refused), D2 outcomes | `src/__tests__/convex/integrations/workbench-public-context.test.ts`; admission in `provider-calls.test.ts` | SEC URL with a search date: lookup still runs, search date stays `publication / metadata`; accession absent from `filings.recent` → `filing: unknown`; provider failure, invalid JSON, unknown dispatch → body read, `filing: unknown`, no redispatch; local rate or 429 → `sec_rate_limit` deferral; stale authority before dispatch → stop |
| PD3a accounting | `src/__tests__/convex/execution/qualification-v2.test.ts` | exact counters: old projection with a `framing_context_read` metadata receipt and a real acquisition, late update leaves them equal; receipt without `qualificationContextId` adds nothing; both steps retain their original grant treatment |
| C1 envelope, fingerprint unchanged, C2 render | `src/__tests__/convex/execution/agent-skills.test.ts`, `agent-definition-selection.test.ts` | historical success without advisories renders identically; instruction-like lead title stays a literal fact |
| C4 versioning | `agent-definition-selection.test.ts`, `operation-conformance.test.ts` | new mission selects v17; pinned v16 mission keeps its shape; generated catalogue still holds v7 unchanged |
| C3 facts | new `src/__tests__/convex/domain/framing-advisories.test.ts` (pure) | mixed-precision candidates, no dated candidate, conflict, reordered inputs give the same key |
| C3/C4 through the registered save | `workbench-framing-uncertainty.test.ts` (convex-test, root transaction limits enabled): the CCC Q3 pattern with frozen inputs | advisory present with headroom; tight child budget (documents, then bytes, including a row crossing the byte limit) → same persisted candidate and successful outcome, no advisory; identical facts on a new save suppressed; replay of the original save after a newer package returns the original facts and pinned method; same inputs under v16 give the prior outcome shape |

**PD5. Review decisions (review 2026-12-03).** Mechanical corrections H1, H2, H4, H5, H9, H10 and M1–M5 are integrated above; H7 and H8 (annex admission, cache provenance) moved with the SEC filing index slice. All review decisions settled. D3, D4 and D5 moved to the SEC filing index slice with B′ (split decided 2026-12-03).

**Decided D1: decide at save.** `modelOperationOutcome` throws `operation_result_capacity` when the rendered string exceeds `MAX_MODEL_OPERATION_OUTPUT_BYTES` = `MAX_OPERATION_RESULT_BYTES` (64 KiB, `resourcePolicy.ts:94`) + the success wrapper's exact overhead (`agentDefinition.ts:317-330,409`). The advisory adds the facts and the method text after the value. An `adjust_framing` value is small, so overflow is unlikely, but it must not turn a successful save into a failed delivery.

| | 1. Decide at save (**decided**) | 2. Drop at render | 3. Enlarge the capacity |
| --- | --- | --- | --- |
| How | The save renders the outcome with the mission's definition and pinned package before storing it; if value + advisory exceeds capacity, the advisory is not stored | The renderer omits a stored advisory that does not fit and delivers the plain success | Add an advisory allowance to `MAX_MODEL_OPERATION_OUTPUT_BYTES` |
| Journal = what the model saw | yes | no: a stored advisory may never be delivered | yes |
| Replay | identical: same stored outcome, same render | identical, but the omission is recomputed each time | identical |
| Limit | unchanged, already derived | unchanged | needs a source for the allowance; facts grow with the turn's leads, so no fixed allowance is derivable |
| Existing failure for an oversized value alone | preserved | preserved | preserved |

**Decided D2: metadata is best effort.** Today any unavailable submissions call returns before the filing is read (`sourceCaptureActions.ts:1173`). The observer already returns typed codes: `operation_outcome_unknown` when a replayed attempt may not dispatch (`:967-971`), `execution_deadline` (`:973-982`), `sec_rate_limit` (`:1073`), provider and URL failures (`:995-1009`); cancellation and stale generation are fenced by `forExecution` before dispatch (`:1063-1077`).

| Lookup result | 1. Metadata is best effort (**decided**) | 2. Current: the read stops |
| --- | --- | --- |
| Accession absent from `filings.recent` (authoritative miss) | read proceeds, `filing: unknown` | read proceeds |
| Provider or URL failure, invalid JSON | read proceeds, `filing: unknown`, failed receipt kept; no retry in this read; a later read of the same accession looks it up again | read unavailable |
| `operation_outcome_unknown` | read proceeds, `filing: unknown`; no redispatch (AGENTS.md: unknown is never retried) | read unavailable |
| `sec_rate_limit` | read deferred as today: the filing body is an SEC call under the same limit | same |
| `execution_deadline`, cancellation, stale generation | read stops as today (existing fences) | same |

**M6. Preserve recorded grants and usage.** Historical acquisition receipts keep their original classification through late updates. A retained SEC submissions attempt cannot authorize a second dispatch.

## Deferred: SEC filing index slice

Moved out of this batch on 2026-12-03 (user decision). Kept as the starting design of that slice; not part of this batch's implementation or tests.

Superseded 2026-12-08 by `.agents/artifacts/sec-filing-index-slice/04-tdd-sec-filing-index-slice.md`, which now owns this design. Replaced there: the durable payload bound to the receipt and the staging or cursor fill (fill jobs scheduled by the action after settlement; an incomplete index is completed on the next miss); the annex year filter (every listed annex may be read, the year sets the order); retries (exact `TECH.md` list and cooldown, no retry after an unknown outcome). The text below is kept as history.

#### From B2: cache, annexes and annex authorization

- **B2b. A shared table of SEC filing facts**, keyed by `(cik, accessionNumber)`, holds `form`, `filingDate`, `fetchedAt` and the provider receipt. An accession's filing date never changes, so a hit is always valid and needs no refresh.
  - Lookup order: the table first. On a miss, fetch the company submissions file and upsert its `filings.recent` entries in bounded batches (large filers list thousands).
  - If the accession is still missing, inspect every `filings.files` annex whose `filingFrom`/`filingTo` range intersects the accession year, in order, until a match; upsert each fetched annex the same way. The accession is normalized once (digits only, the form `secFilingPublicationTime` already matches, `sec.ts:386`) for both the key and the match. Its two-digit year (`0000320193-24-…`) is matched against the four-digit years of each annex range, so no century is assumed. Rows without a valid `YYYY-MM-DD` filing date are not stored.
  - Concurrent misses can each call the SEC; the upsert is idempotent on the key, so the table never holds duplicates. "Once" means once per miss, not once globally.
  - If the accession is still missing, `filing` stays `unknown`. A search estimate never fills it.
- **Annex authorization.** Today admission reconstructs only the filing URL and the company submissions URL for a confirmed SEC read (`workbenchPublicContext.ts:58-68`), and enforces the input hash (`providerCalls.ts:635`). An annex request is admitted only for a file name listed by the already validated submissions response of the same CIK. The URL is built server-side as `https://data.sec.gov/submissions/<name>` from a name matching the SEC annex pattern (no path separators). The annex URL is part of the receipt key (`<scope>:refresh_filing_index:<url>`), so two annexes never collide and a replay of one is recognized. (B′: these fetches belong to the index's `refresh_filing_index` operation and its protected transport, never to a filing-body read.) The existing transport controls apply unchanged: authority before DNS, validated pinned address, refused redirects, bounded buffered response, authority and cancellation rechecked before dispatch (`sourceCaptureActions.ts:1048-1110`). A rate reservation never authorizes a call.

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


#### B′. One owner for SEC filing facts (decided 2026-12-03, supersedes the B2b producers, PD3b writer, D3 and D4)

The company submissions file is fetched and partly discarded in five places today:

| Caller | Moment | Kept |
| --- | --- | --- |
| `companyResolution.ts:129` (`preflightCompanyWithResolver` → `resolver.revalidate`, `sec.ts:748`) | company preflight, before the dossier exists | identity only |
| `companyResolution.ts:1129` (`revalidateRun`) | research start (`researchWorkflow.ts:97`), after framing | count and rows, returned then dropped |
| `sourcePreparationActions.ts:171` | Sources regulatory discovery | a few selected filings |
| `secEvidence.ts:58` | filing read without a known primary document | one file name |
| `sourceCaptureActions.ts:1144` | framing SEC read | one date |

**Decided scope (option 1):** create the owner now; connect the framing read and company resolution to it; leave Sources discovery and the primary-document lookup unchanged, recorded as an explicit follow-up that reuses this owner.

The owner (`convex/secFilingIndex.ts`, parser in `convex/integrations/sec.ts`):

- **One fetching entry point**, `refreshSecFilingIndex(cik, cause)`: the only code that downloads the submissions file or an annex for the index, under one provider operation `refresh_filing_index`.
- **Transport (decided T1, re-review 2026-12-03): the protected pinned transport, for every cause.** The existing resolver (`createSecCompanyResolver`) uses plain `fetch`: redirects followed, timeout cleared at headers, `response.json()` unbounded (`sec.ts:436-476`); B′ must not inherit that. The pinned loop in `readPinnedPublisher` (`sourceCaptureActions.ts:1038-1110`: authority before DNS, validated public address, refused SEC redirects, authority and cancellation rechecked before dispatch, bounded buffered body, signal over the whole read) is extracted into a shared transport whose authority check is a callback supplied by the cause; the framing behavior stays byte-identical. Retry policy is the only other per-cause variation: `framing_miss` makes one attempt within the read's remaining deadline and returns `sec_rate_limit` as a typed deferral (D2); `preflight` and `revalidation` keep bounded attempts (`MAX_SEC_ATTEMPTS`), and after any rate wait they obtain a fresh `reserveSecRateLimit` grant and recheck authority before dispatch.
- **Receipts and authority per attempt.** Every attempt records its receipt before dispatch through the existing `recordAttempt`, with the cause's identity: `framing_miss` carries the framing request, generation, lease and the exact URL, and `providerCalls` applies the framing identity, input and lease checks to `refresh_filing_index` as it does to framing reads today (`providerCalls.ts:533-660`), and again at settlement (`:1344`); `revalidation` keeps its run/generation receipt and the post-fetch generation check (`companyResolution.ts:1114-1137`); `preflight` keeps its visitor authorization (`:437-442`). A stale caller never advances framing; a successful public fetch may still fill the index.
- **Result returned to the caller.** The full parsed snapshot from the same fetch: company identity, `filingCount`, filing rows, annex descriptors, plus the found filing if one was asked. `revalidateRun` keeps its existing result (`secFilingCount`, `filings`, `companyResolution.ts:1140-1155`) and its simulation branch ahead of any fetch (`:1074-1091`); preflight keeps CIK validation, website enrichment, expiry and persistence.
- **Durable fill bound to its receipt.** The validated rows are stored with the successful receipt in the mutation that settles it (`fill` payload keyed by `providerCallId`), then the scheduled `fill` writes them in batches. An interruption after settlement leaves a durable payload that the scheduled job, or the next call, completes without a new dispatch. The root CIK and annex membership are checked where the response is parsed, before that mutation; a successful receipt for one company can never carry rows of another. `cause` is `preflight` (authenticated visitor, paid work authorized, as `preflight` checks today, `companyResolution.ts:437-442`), `revalidation` (run and generation, as `revalidateRun`), or `framing_miss` (the active framing request and generation, checked by the caller before the call). An annex URL is built only from a file name listed in the validated submissions file. Rows (`accessionNumber`, `form`, `filingDate`, `primaryDocument`) are written by the scheduled batched job decided in D3.
- **One read API**: `filingFacts(cik, accession)`; consumers never call the SEC for these facts.
- **Completion through the same entry point, in an executable order**: an absent accession (normalized at the index boundary, dashed or not) triggers a fetch of the recent file; if still absent, the annexes whose `filingFrom`/`filingTo` range intersects the accession's year are fetched in order; an overlapping or inconclusive range fetches every intersecting annex; still absent → `filing: unknown`. No "filed after the last refresh" inference.
- **Moment of the first fill (D5): company preflight.** Preflight and `revalidateRun` obtain the company identity from `refreshSecFilingIndex`, which returns the parsed company with the rows it stores, so they stop downloading the file themselves. Framing reads find the index already filled.

In this deferred design, separate index maintenance would have its own operation; the operation belongs to the index, not to framing. H7 annex admission and H8 provenance move into the owner and apply to a single receipt shape.


#### Cross-decision rows for B′

| B′ single owner × B2a allowance | `refresh_filing_index` is neither `framing_context_read` nor acquisition, under every cause |
| B′ × D2 best effort | a failed or unknown `framing_miss` refresh leaves `filing: unknown`; rate limit defers the read as today |
| B′ × D3 scheduled fill | the caller gets its answer from the parsed file; the payload is durable with its receipt; a miss before rows land fetches again under a new attempt and answers from its own response (tested in both orders) |
| B′ × D5 preflight | preflight receipts are visitor-scoped, not run-scoped; provenance relies on the receipt bound to its parsed rows, not on a dossier |
| B′ × D2 retries | framing_miss: one attempt, typed deferral on rate limit; other causes: bounded attempts with a fresh grant and authority recheck |
| B′ × B2a accounting | a receipt without `qualificationContextId` produces no qualification projection (`qualificationUsage.ts:150`); with one, `refresh_filing_index` is `technical`; neither case touches `readings` |
| B′ × H8 provenance | one receipt shape for every cause; CIK from the receipt key |

**Decided PD3b: one row per accession, batched insert.**

Facts verified in code:

- `parseEvidenceSnapshot` (`sec.ts:317-372`) already turns the columnar `filings.recent` arrays into `{ accessionNumber, form, filingDate, primaryDocument }` rows; annex files use the same columnar shape, so one parser serves both.
- A company file can exceed Convex's document limits for large filers (`CONVEX_MAX_DOCUMENT_BYTES`, `CONVEX_MAX_ARRAY_VALUES`, `resourcePolicy.ts:344-345`), so a per-company document cannot hold it.
- Batched writes have a precedent: `DOSSIER_PURGE_BATCH = 100`, "a byte-safe batch under Convex write limits, not a purge allowance" (`resourcePolicy.ts:329-330`, `dossierPurge.ts:28`).

| | 1. One row per accession, batched insert (**decided**) | 2. One document per company | 3. Store only the requested accession |
| --- | --- | --- | --- |
| Shape | `secFilingIndex { cik, accessionNumber, form, filingDate, primaryDocument, fetchedAt, providerCallId }`, index `by_cik_and_accession` | `{ cik, filings: [...] }` | same row as 1 |
| Fits Convex limits | yes | no for large filers | yes |
| Meets B2b | yes | yes in principle | no: every other accession misses again |
| Writes | the action answers the current read from the parsed response first, then sends rows in batches of a named policy `SEC_FILING_FACTS_WRITE_BATCH` (same rationale as `DOSSIER_PURGE_BATCH`) to an internal mutation | one write | one write |

Batch size derivation: `SEC_FILING_FACTS_WRITE_BATCH` derives from the binding per-mutation constraint for this profile (one index read and at most one write per row, plus the receipt check and the mutation argument size), not from the purge precedent's profile.

Write rules under option 1: insert when absent; when present with a different `filingDate`, the newer fetch replaces it and keeps its receipt (earlier readings keep the evidence they recorded). Each batch mutation (scheduled, D3), in the same transaction as its writes: loads the receipt and requires a successful `refresh_filing_index` call on `service: sec` whose receipt key URL names this CIK and this source (submissions file or the named annex); takes the CIK from that receipt, never from the rows, and requires the response root CIK to match before rows or annex descriptors are accepted; stores only rows with a normalized accession and a valid `YYYY-MM-DD` filing date. An interrupted job leaves a partial but correct index, since every row stands alone.



**Decided D3: a scheduled job fills the cache.** The read action runs under the platform deadline `CONVEX_NODE_ACTION_TIMEOUT_MS` (600 s, `resourcePolicy.ts:69`, applied at `operations.ts:1290`). Convex's per-transaction limits as mirrored by `convex-test` (`transactionMetrics.js:10-18`) are 4,096 database queries, 32,000 documents read and 16,000 written, 16 MiB read and written. Each upsert costs one index query and at most one write, so `databaseQueries` binds: one mutation can take a few thousand rows, and a typical company file (about 1,000 recent filings) fits in one or two mutations. These are platform figures, not measurements of this code.

| | 1. Inline, after the read's own date | 2. Scheduled job (**decided**) |
| --- | --- | --- |
| How | The action takes the current accession's date from the parsed response, finishes the read, then writes the rows in batches before returning | The action schedules a mutation chain with the parsed rows as arguments (≤ 16 MiB) |
| Fences (H8) | receipt check per batch; the liveness check adds nothing to row correctness | receipt check per batch; same guarantee |
| Deadline or cancellation | stop writing; the cache is partial but every stored row is correct | independent of the read |
| Cost to the read | one or two extra mutations for a typical file (estimate) | none |
| New machinery | none | a scheduled chain, its failure handling and its own tests |

D3 correction (user challenge, 2026-12-03): the liveness fence was wrongly presented as a cost of option 2. That fence keeps a late result from advancing dossier state. The cache holds public SEC facts whose correctness does not depend on the read still running. What makes a row trustworthy is the same in both options: an internal function called only by server code, a successful `refresh_filing_index` receipt on `service: sec`, the CIK taken from the receipt, the root CIK matching, and validated rows. Receipts store no response hash (`providerReceiptValidators.ts`), so neither option can prove the rows byte-for-byte; both rely on the internal-call boundary.

Decided shape (aligned with B′): once `refreshSecFilingIndex` has parsed a file and answered its caller, it schedules `secFilingIndex.fill` with `{ providerCallId, source, rows }` (validated rows, far below the 16 MiB scheduled-argument limit) and returns. `fill` checks the receipt once, writes one batch, and schedules itself for the rest. A failed or dropped job leaves the cache incomplete but correct; the next miss refills it. Tests: rows land after the read returns; a foreign or failed receipt writes nothing; a malformed row is skipped; a fill interrupted between batches resumes or leaves only correct rows; two overlapping fills converge on the same contents. The H8 batch rule drops "attempt still active" and keeps every other check.

**Decided D5: preflight feeds the index.** Correction: B′ first assumed company confirmation and revalidation are the same moment. They are not: preflight resolves the company before the dossier exists (`companyResolution.ts:429-458`, records SEC receipts at `:348-356`), the dossier is created in `framing` (`researchLaunch.ts:155`), and `revalidateRun` runs only at research start, after framing (`researchWorkflow.ts:97`). Framing reads therefore happen before revalidation.

| | 1. Preflight feeds the index (**decided**) | 2. Dossier creation schedules a refresh | 3. First framing miss only |
| --- | --- | --- | --- |
| SEC calls | none added: preflight already downloads the file | one more per dossier, seconds after preflight | one at the first SEC read |
| Moment | the company is established | the dossier exists | only when needed |
| Authority for the write | preflight's own SEC receipt (public facts; no dossier needed) | the dossier | the framing request |
| Waste | a preflight without a dossier still fills public facts | a duplicate download | none, but the first read waits |


#### B′ signatures

```ts
// secFilingIndex.ts
type SecIndexCause =
  | { kind: "preflight"; visitor: Id<"visitors"> }
  | { kind: "revalidation"; runId: Id<"researchRuns">; executionGeneration: number }
  | { kind: "framing_miss"; requestId: Id<"agentOperationRequests">; expectedGeneration: number; lease: PiLease; deadlineAt: number }
export async function refreshSecFilingIndex(ctx: ActionCtx, cik: string, cause: SecIndexCause, need?: { accessionNumber: string }): Promise<SecIndexSnapshot> // company, filingCount, filings, annexDescriptors, filing?
// convex/integrations/pinnedPublicTransport.ts (extracted from readPinnedPublisher): readPinnedJson(url, { checkAuthority, signal, maxBytes, refuseRedirects })
export const filingFacts = internalQuery({ args: { cik, accessionNumber }, … })
export const fill = internalMutation({ args: { providerCallId, source: "submissions" | `annex:${string}`, rows, offset }, … })
// scheduled by refreshSecFilingIndex (D3); verifies the receipt and takes the CIK from it; writes one batch; schedules the next
```

#### B′ test row

| B′ index: transport, causes, provenance | `sec-adapter.test.ts` with a real-shaped recent file and annex; index tests through preflight, `revalidateRun` and a framing miss | redirect refused and body bound exceeded during consumption; authority revoked before dispatch and between recent file and annex; framing_miss dispatch count 1 and typed deferral on 429/local rate; successful receipt for A with rows for B rejected; failed and unknown receipts write nothing; interruption after settlement completes without a new dispatch; framing read before and after fill lands (deterministic); overlapping fills in reverse order keep the newer fact; revalidation returns count and list with fill pending; identity failure prevents preflight persistence; fill failure never invalidates identity; simulation branch unchanged; framing transport unchanged (characterization before extraction) | foreign receipt, mismatched root CIK, malformed row, missing date, cancellation between batches; company resolution result characterized before the parser is shared |

#### Open findings from the third review pass (2026-12-03), to resolve in that slice

- HIGH: one operation for three authorities; `providerCalls` selects checks by operation name (`providerCalls.ts:533,1344`), so admission and settlement need mutually exclusive cause-specific shapes; the annex URL must be derived from a validated root snapshot and bound to the receipt key and input hash.
- HIGH: the fill payload cannot live on the receipt (transport up to 16 MiB, `resourcePolicy.ts:118`; document limit 1 MiB, `:344`); stage byte-bounded chunks or a storage object bound to the successful receipt; `fill` takes only the receipt ID and a cursor.
- HIGH: the index module mixes the Node network path (`sourceCaptureActions.ts:1` is `"use node"`) with queries and mutations; split refresh/transport (Node) from lookup/fill (database runtime).
- HIGH: per-step result contract: at the recent file or an annex, provider/URL/parse failure or unknown dispatch ends traversal with `filing: unknown`; rate limit defers; deadline, cancellation, stale stop; only a parsed miss advances; "one attempt" is per URL.
- MEDIUM: keep `observeDispatch` through the extracted transport; characterize request headers, redirect behavior, abort during body and dispatch outcome before extraction; preserve each caller's SEC user-agent rule.
- MEDIUM: preflight identity: derive the visitor from the authenticated principal; distinct receipts per visitor.

## Patterns to Follow

- Relay tests drive the real relay against a controlled upstream: `src/__tests__/config/workbench-relay.test.mjs` (e.g. SSE above 1 MiB, line ~908).

## Scope

- **Next slice: SEC filing index.** Its decided design (B′, T1, PD3b, D3, D5, B2 annexes and cache) and the open review findings are kept in "Deferred" below. It also covers the existing SEC resolver (`createSecCompanyResolver`), which follows redirects, does not pin the validated address and does not bound JSON bodies for its callers: company search and preflight (`companyResolution.ts:335`), revalidation (`:1098`), evidence retrieval (`evidenceActions.ts:446`), Sources preparation (`sources/preparationSec.ts:35`); filing HTML is size-bounded but follows redirects (`sec.ts:532-600`).
- Out of scope: CCC q2 question partition; refusal messages that restate method fragments; a system-computed recency order; new paid runs.
