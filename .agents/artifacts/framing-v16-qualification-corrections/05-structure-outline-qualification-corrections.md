---
type: structure-outline
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "360a366c2820117e4071e8e9c1f9fb3be5eec49c"
flow: tdd
---

# Framing v16 Qualification Corrections: Implementation Outline

Seven phases implement the approved [TDD](04-tdd-qualification-corrections.md) (this batch only; the "Deferred: SEC filing index slice" section is out). Each phase starts with a failing test at the real boundary, then the smallest change, then focused checks. Phases 1–4 are independent of the advisory work. Phase 5 moves the documentation registry out of AGENTS.md, as a separate commit. Phases 6–7 build the advisory channel, then its framing trigger.

## Desired End State

- The evaluation relay forwards any request body; SSE and non-streaming response rules are unchanged.
- Provider dates are parsed strictly in one place, keep day vs instant precision, and keep their real origin; an SEC filing date comes only from the SEC.
- Preserve the original provider-call accounting for existing dossiers and qualification grants. Verify SEC filing dates against the matching accession. For new ordinary dossiers, exclude direct SEC filing requests from the reading count within the authorized time and SEC request rate.
- A Workbench v17 framing save with an open event can return a non-blocking advisory about unread or uncited later leads, with the rule text read from the pinned `research-methods-v8` package. v16 missions are unchanged.

## Implementation Overview

- [x] Phase 1 ✅: The relay forwards requests above 128 KiB
- [x] Phase 2 ✅: One strict date owner keeps precision
- [x] Phase 3 ✅: Exa dates reach reconciliation with their precision
- [x] Phase 4 ✅: Verify SEC filing dates and preserve existing grants
- [x] Phase 5 ✅: The documentation registry lives in `documentation-policy.json` (separate commit)
- [x] Phase 6 ✅: A success can carry an advisory rendered with its pinned method (v17)
- [x] Phase 7 ✅: The framing save advises on competing leads, never blocking

## Phase 1 ✅: The relay forwards requests above 128 KiB

Smallest independent fix (TDD §A); unblocks the Adobe scenario in the next qualification.

### Change Outline

```diff
 // scripts/evaluations/workbench-browser/relay.mjs (~266-276)
 for await (const part of req) {
-    inputBytes += part.length;
-    if (inputBytes > TOOLING_POLICY.relayRequestMaxBytes)
-        throw new Error("Input byte bound");
     input.push(part);
 }

 // convex/resourcePolicy.ts (~468)
 export const TOOLING_POLICY = {
-    relayRequestMaxBytes: 131_072,
```

Tests in `src/__tests__/config/workbench-relay.test.mjs` (real relay, controlled upstream, pattern of the SSE-above-1-MiB test ~908):

- RED: a valid body of 131,073+ bytes reaches the upstream intact, once, and settles.
- An upstream rejection of that body is preserved to the caller.

### Validation

#### Automated Verification

- [x] `node --experimental-strip-types --test src/__tests__/config/workbench-relay.test.mjs`
- [x] `pnpm resource-policy:check`

#### Manual Verification

None.

## Phase 2 ✅: One strict date owner keeps precision

Pure foundation for phases 3, 4 and 6 (TDD B1 parser, B3, B4, `newer`).

### Change Outline

```ts
// convex/domain/documentDates.ts
export function parseProviderDate(raw: string): { value: string; precision: "day" | "instant" } | undefined
// "YYYY-MM-DD" → day (calendar-checked); ISO instant only with Z or ±hh:mm; else undefined
export function providerDateEvidence(raw: string, kind: DateEvidence["kind"], origin: DateEvidence["origin"]): DateEvidence | undefined
export function newer(a: DateEvidence, b: DateEvidence): boolean // later in every offset −12:00..+14:00
```

```diff
 group(kind)                                   // documentDates.ts ~130-150
-  conflict := instants differ || (has day && day prefixes differ)
+  conflict := instants differ by epoch
+           || some day disagrees with another day
+           || some day contains no instant under any offset −12:00..+14:00
 forms(text)
-  match every wire dateline anywhere in the text
+  only the first wire dateline counts; accept "Sept.", runs of whitespace,
+  line breaks inside GLOBE NEWSWIRE / BUSINESS WIRE
```

`unambiguousDocumentTime` and `recordedDocumentDate` keep their numeric aliases for existing consumers; comparisons use evidence, never the alias.

Tests:

- `src/__tests__/convex/integrations/document-dates.test.ts` (pure): `2026-02-30` → undefined; zone-free instant → undefined; midnight instant vs day; equal instants across midnight are not a conflict; `newer` at −12:00 and +14:00 edges; quoted older dateline ignored; each new dateline variant.
- `src/__tests__/convex/sources/documentary-control-recovery.test.ts` (~760): a day and a midnight instant stay distinct through capture metadata; saved material rebuilt from a legacy numeric alias keeps its date.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/integrations/document-dates.test.ts src/__tests__/convex/sources/documentary-control-recovery.test.ts`

#### Manual Verification

None.

## Phase 3 ✅: Exa dates reach reconciliation with their precision

Ingress uses the phase 2 parser (TDD B1 at ingress, B5).

### Change Outline

```text
Exa search result ──parseProviderDate──▶ lead { publishedAt?: number, publishedDate?: DateEvidence }
                                              │ (numeric alias derived from the evidence)
framingReading ◀──────────────────────────────┘  metadata evidence keeps day/instant
Exa Contents { publishedDate? } ──matched URL──▶ metadata evidence in documentDates (B5)
```

```text
convex/integrations/exa.ts, exaSearchClient.ts   lead carries the structured date; Contents type gains publishedDate?
convex/integrations/exaContentsClient.ts         validator accepts optional publishedDate
convex/sourceDiscoveryActions.ts                 parseProviderDate instead of Date.parse
convex/workbenchPublicContextActions.ts          framingReading builds evidence from the structured date
convex/sourceCaptureActions.ts (~1310)           Contents publishedDate → metadata evidence (exact URL match only)
```

Tests:

- `src/__tests__/convex/integrations/exa-adapter.test.ts`, `exa-contents-adapter.test.ts`: day, instant, invalid and zone-free dates.
- `src/__tests__/convex/integrations/workbench-public-context.test.ts` through acquisition: Contents date used on an exact URL match; ignored when invalid or ambiguous; a search lead with a day date stays a day.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/integrations/exa-adapter.test.ts src/__tests__/convex/integrations/exa-contents-adapter.test.ts src/__tests__/convex/integrations/workbench-public-context.test.ts`
- [x] `pnpm convex:check`

#### Manual Verification

None.

## Phase 4 ✅: Verify SEC filing dates and preserve existing grants

The user’s 2026-12-03 decision supersedes the earlier proposal to exclude the submissions lookup from every grant. Existing dossier and campaign call allowances keep their original unit. The submissions lookup and the body are separate attempts, each recorded as `framing_context_read` with its own step. A search estimate remains publication metadata. Only an SEC accession match establishes the filing date.

- [x] With one previously authorized call, the submissions lookup succeeds and the body is refused before dispatch. With two authorized calls, both succeed. The existing-grant regression failed before the correction.
- [x] Public-context, provider-call and qualification usage suites passed (117 tests).
- [x] Direct SEC requests in new ordinary dossiers retain both receipts and leave the ordinary reading allowance available for another source.

<!-- notification project=agentic-resilience-workbench sender=Codex event=scope-decision key=framing-ordinary-exa-spend-authority revision=existing-grants-restored messageId=1343 receipt=/home/abdwhb/.local/state/agent-stack/notify/8b1090265ea7f1e1836ac8f5f312753883a56a6ed8c36981a59f93dff88d92ff.json -->

The focused suites passed with 118 distinct cases, including a confirmed SEC read without an ordinary reading grant. Convex typechecking passed and the local watcher applied the index and functions.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v16-direct-sec-ordinary revision=direct-sec-ordinary messageId=1344 receipt=/home/abdwhb/.local/state/agent-stack/notify/112a289da220291fd5ae2bbe671483d65490b765e6dde9b1a6e66522e937df9c.json -->

## Phase 5 ✅: The documentation registry lives in `documentation-policy.json` (separate commit)

Preparatory step decided by the user: phase 6 adds a reference document, and AGENTS.md requires every document to be registered. The registry moves out of AGENTS.md first, with no change to what the checker accepts.

### Change Outline

```diff
 AGENTS.md (Document Authority and Required Reading)
-`pnpm docs:check` reads this table in order: the first matching path applies (…)
+`pnpm docs:check` reads [the documentation registry](documentation-policy.json) in order: the first matching path applies (…)
-<!-- documentation-policy:start -->
-| Path | Role | Word warning | Responsibility |
-| … 26 rows … |
-<!-- documentation-policy:end -->
 …
-New normative documents require an explicit user decision on ownership and an update to this table.
+New normative documents require an explicit user decision on ownership and an update to the documentation registry.
```

```jsonc
// documentation-policy.json (new, format 2; rows in the current table order)
{
  "formatVersion": 2,
  "rules": [
    { "path": "AGENTS.md", "role": "reference", "wordWarning": null,
      "responsibility": "Agent conduct, authorization, development and verification rules." },
    { "path": "context/TECH.md", "role": "reference", "wordWarning": 6000, "responsibility": "…" }
    // … every current row, same order, same values
  ]
}
```

```diff
 // scripts/check-documentation.ts
 function readPolicy(): Rule[] {
-    parse the marked Markdown table in AGENTS.md
+    parse documentation-policy.json; require formatVersion 2
+    same row checks: known role, wordWarning null or positive integer, relative path without
+    "."/"..", unique path, no glob on reference/context, AGENTS.md registered as reference
+    errors prefixed "documentation-policy.json:"
 }
```

Tests in `src/__tests__/config/documentation.test.ts`: the fixture writes `documentation-policy.json` instead of the AGENTS.md table; existing cases keep their expectations (first-match policy, excluded raw captures, retired locations, word counts, gitignored targets). The malformed-policy case becomes: unknown role, wrong `formatVersion`, duplicate path, glob on a reference, missing AGENTS.md rule, invalid JSON.

### Validation

#### Automated Verification

- [x] Before the change, save `pnpm docs:check` output. After it, the run reports the same Markdown file count, the same reference paths and 0 errors. Only the AGENTS.md word count changes, because the table leaves it.
- [x] `pnpm exec vitest run src/__tests__/config/documentation.test.ts`
- [x] `pnpm lint` (file-line limit, imports) and `pnpm format:check`
- [x] Separate commit containing only `documentation-policy.json`, AGENTS.md, `scripts/check-documentation.ts` and `src/__tests__/config/documentation.test.ts`.

#### Manual Verification

- [x] Inspected the committed AGENTS.md section. It links to the registry, preserves first-match order, and directs new normative document registrations to the registry.

Local commit `b197014f` contains the four planned files. All 26 ordered rules match the previous table. The checker found 85 Markdown files and zero errors before and after, with one additional link to the registry. All 17 CLI tests passed. Lint and format checks passed with warnings.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v16-documentation-registry-b197014f revision=b197014f messageId=1345 receipt=/home/abdwhb/.local/state/agent-stack/notify/2cbb114207ad974f175794361cd7c2e146f69f1fb201b1caab4ffe2144244ed8.json -->

Review follow-up: all six findings closed by independent review of the two-file working diff. Ten CLI tests failed before the fixes; all 26 passed afterward. Temporarily sorting rules by path length failed the reversed-order test. Focused TypeScript, Biome, documentation and diff checks passed on Linux.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v16-docs-phase5-review-fixes revision=phase5-review-fixes messageId=1347 receipt=/home/abdwhb/.local/state/agent-stack/notify/d2c8553ecd902927ac52a63ff5c47f3049999b9471ed968aaa7d9b0ed65b5596.json -->

## Phase 6 ✅: A success can carry an advisory rendered with its pinned method (v17)

The shared harness journals optional facts with successful outcomes and renders the method from the mission’s bound package. An ordinary success keeps its previous byte representation. The definition defaults to v17 for new missions. Historical missions retain their definition and package.

### Change Outline

```ts
// stored outcome (operationContracts.ts commonOperationSuccessValidator, agentSchemas.ts per-agent success)
{ kind: "success", valueJson, progressKeys?, advisories?: [{ code: string, factsJson: string }] }

// AgentDefinition (agentDefinition.ts)
advisoryMethods?: Record<string, string> // code → path relative to the bound skill directory

// modelOperationOutcome: success with advisories
{ kind: "success", value, advisories: [{ code, facts, method: <skillResource(binding, resolved path).content> }] }
```

```text
agent-skills/workbench-framing/references/event-chronology.md (new)   the chronology rule, moved from SKILL.md (lines 14, 22)
agent-skills/workbench-framing/SKILL.md                               one sentence where the rule was: read the reference before calling an event the latest
documentation-policy.json                                             + event-chronology.md, role reference (approved by the user)
scripts/sync-agent-skills.ts                                          existing package scripts use the new default target research-methods-v8
convex/integrations/agentSkillPackages.json                           + research-methods-v8; v7 byte-identical
convex/domain/framingContracts.ts                                     + WORKBENCH_CHRONOLOGY_ADVISORY_VERSION = 17
convex/domain/workbenchAgent.ts                                       workbenchV17Definition extends v16, binds v8,
                                                                      advisoryMethods { unread_competing_leads: "references/event-chronology.md" }
convex/execution/agentCatalog.ts, agentAuthorityCatalog.ts            v17 active; v16 historical with its authority
convex/execution/operationResults.ts                                  operationSuccess(..., { advisories })
convex/execution/agentDefinition.ts                                   render + renderedOutcomeFits(definition, outcome) for D1
```

Tests:

- `src/__tests__/convex/execution/agent-skills.test.ts`: v8 holds `event-chronology.md`; every `advisoryMethods` path resolves in its bound package; v7 unchanged; update the `["workbench_v1", 16, …]` row and v7 path expectations.
- `src/__tests__/convex/execution/agent-definition-selection.test.ts`: a new mission selects v17; a pinned v16 mission stays v16; update the version pins (also `qualification-method-comparison.test.ts:115`, `separated-agent-context.test.ts:477`, `operation-conformance.test.ts:372`).
- Render tests: a success without advisories renders byte-identically; a stored advisory renders facts plus the v8 method; an instruction-like lead title stays a literal fact; `operationResultKey` is unchanged; `renderedOutcomeFits` is false when value + advisory exceeds `MAX_MODEL_OPERATION_OUTPUT_BYTES` and true for the value alone.

### Validation

#### Automated Verification

- [x] `pnpm agent-skills:check` and `pnpm docs:check` (the new reference is registered)
- [x] `pnpm exec vitest run src/__tests__/convex/execution/agent-skills.test.ts src/__tests__/convex/execution/agent-definition-selection.test.ts src/__tests__/convex/execution/operation-conformance.test.ts`
- [x] `pnpm convex:check` and `node --experimental-strip-types scripts/check-execution-boundaries.ts`

#### Manual Verification

- [x] Reviewed the chronology reference and its entry point. The packaged rule uses direct instructions and contains no qualification case:
  - the rule text exists once, and `SKILL.md` says when to read it;
  - the reference states problem, result, reason, conditions, then procedure, as direct imperatives;
  - no qualification or regression case appears as an example (no CCC, no Q3 2026); use neutral placeholders or no example.
- Known limit: moving the rule out of the always-loaded `SKILL.md` changes model behavior that these tests cannot measure; only a new qualification, under a new mandate, measures it.

## Phase 7 ✅: The framing save advises on competing leads, never blocking

Domain trigger on the shared save path (TDD C3, C4, PD1, PD2, D1).

### Change Outline

```text
applyFromWorkbenchInTx (framingCore.ts:579)
  persistWorkbenchFraming(prepareWorkbenchFraming(...))
  if definition.advisoryMethods has "unread_competing_leads" and the event is open
    try
      advisory = ctx.runQuery(internal.framingAdvisories.competingLeadAdvisory, args,
                              { transactionLimits: ADVISORY_READ_LIMITS })
    catch → advisory = null                      // never blocking
    if advisory and !renderedOutcomeFits(...) → advisory = null   // D1
  framingOperationResult(result, advisory)      // workbenchAgentOperations.ts:101
```

```text
competingLeadAdvisory (convex/framingAdvisories.ts, internalQuery)
  rows := by_mission_and_input_kind for search_public_context, read_public_context, acquire_document, adjust_framing
  keep documentary rows passing framingObservationRefusal for the active message authority
  collect previously delivered advice from adopted successful saves across the mission
  facts := competingLeadFacts(leads, readings, cited)         // convex/domain/framingAdvisories.ts (pure)
  if no facts → null
  key := advisoryFactsKey("unread_competing_leads", facts)
  if an earlier adopted adjust_framing outcome carries key → null   // PD2, once per turn
  → { code, factsJson }
```

```text
convex/resourcePolicy.ts   framingAdvisoryReadLimits(ctx.meta.getTransactionMetrics())
                           Use remaining document, byte and query allowances after persistence. Reserve the measured outer work plus one crossing row (at most one Convex document).
```

Tests:

- New `src/__tests__/convex/domain/framing-advisories.test.ts` (pure): unread undated lead; read lead judged by its reading; uncited later reading; mixed day/instant candidates (lead must be newer than both); no dated candidate; `conflict` counts as undated; SEC filing date before publication; reordered inputs give the same key.
- `src/__tests__/convex/execution/workbench-framing-uncertainty.test.ts` (convex-test, root transaction limits on), the CCC Q3 pattern with frozen inputs: advisory present on v17; tight child budget (documents, then bytes, including one row crossing the byte limit) → same persisted candidate and successful outcome without advisory; identical facts on a second save → no advisory; replay of the first save after a newer package → original facts and pinned method; same inputs on v16 → prior outcome shape.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/domain/framing-advisories.test.ts src/__tests__/convex/execution/workbench-framing-uncertainty.test.ts`
- [x] Falsifiability: temporarily remove the `try/catch` and the PD2 key check; the never-blocking and suppression tests fail; restore.
- [x] Batch close: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm agent-skills:check`, `pnpm docs:check`; `pnpm test:duplication` for new repeated test blocks.

#### Manual Verification

- [x] The local Convex watcher published the backend. A deterministic browser-test dossier activated Workbench v17 and persisted framing revision 2 with Workbench origin and zero provider calls. The fixture was closed after inspection. The competing-lead and replay scenarios were exercised through Convex integration tests.
- A new paid qualification needs a new mandate and explicit approval.

The v17 save first failed its integration test because the journaled outcome lacked the expected advisory. The real dispatch boundary now verifies stored facts, pinned rendering, exact replay, and the same analyst-visible candidate with either child limit exhausted. Disabling the child-query recovery made the limited saves fail. Disabling duplicate suppression emitted a second advisory. A separate red/green check caught duplicate advice after an instruction-version change within the mission. The implementation compares canonical fact strings directly without an additional digest.

The seven-phase review confirmed both SEC steps and their grant treatment. The temporary metadata operation was never committed on a branch. A read-only scan of the local Convex database found ordinary reading receipts and zero receipts with that intermediate identity, so no compatibility path or data reset was required. The browser-test harness now drops the ordinary-dossier SEC marker when converting its fixture to a browser-test dossier, matching the real fixture author. The large-message integration scenario retains its original 38 KiB transaction allowance.

The chronology comparison uses known publication evidence when filing evidence conflicts. Replay is tested with a second valid package containing different method bytes. The published v17 skill instructs the model to read the reference before describing an event as latest. The reference also directs the model to compare leads before asking the analyst to choose. The reviewer suggested adding this second trigger to the entry-point sentence. Two v17 records already existed in the local backend; the v8 package remains immutable for replay. Whether the model consults the method in that situation remains a semantic qualification question.

Final validation on 2026-12-03 passed: 270 protocol tests and all 3,793 Vitest tests in 370 files, application and Convex typechecking, the production build, lint, formatting, agent-skill freshness, test duplication and documentation checks (86 Markdown files, 468 links, zero errors). Lint reported 35 warnings and 8 informational diagnostics; the formatter reported one archived file above its size threshold, and Vite reported a client chunk-size warning. The local watcher applied the final backend code. No paid qualification ran.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v17-qualification-corrections-complete revision=workbench-v17 messageId=1348 receipt=/home/abdwhb/.local/state/agent-stack/notify/a597fdeb052435ce9b4c77a7c5343406678057c3c16108416014f648bc6ac33f.json -->

## Clarification method correction, 2026-12-03

Workbench v18 supersedes the v17 method for new conversations. The framing entry point directs the agent to consult the chronology method both before ranking an event as latest and before asking the analyst to choose among plausible events. The reference explains how checking the evidence first can resolve a factual ambiguity. The existing v17 definition retains its v8 package. The correction affects the framing method alone.

The current-package regression first failed on v17 because its entry point omitted the clarification trigger. After publication in the v9 package, 166 targeted tests passed across ten files, including historical binding and replay, initial mission selection, and offline SDK calibration. Application and backend typechecks, execution ownership, skill freshness, documentation, and test duplication checks passed. A fresh local simulated mission selected v18 and saved revision 2 with zero provider calls. These checks establish delivery of the instruction. Real-model compliance remains unmeasured.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-clarification-v18 revision=workbench-v18 messageId=1349 receipt=/home/abdwhb/.local/state/agent-stack/notify/cafe158408784f9cb4e938aed8e6f32163403fcf91e4aa7f8122e29cb998f3de.json -->

## Source candidate date provenance correction, 2026-12-04

The cross-phase review found that the phase 4 capture checks did not cover the separate source candidate consumed after Start. In the failing test, the matched SEC submission dated the filing April 15, but the candidate presented Exa's May 7 estimate as a filing date. The reservation now persists the search date evidence alongside its numeric alias. Candidate and capture aliases derive their date kind from the reconciled evidence. Prior SEC framing candidate rows with only an undocumented numeric alias expose an unknown date. The independent issue about recognizing a SEC report field in third-party text remains open.

Before the correction, the historical candidate and both Workbench handoff cases failed in documentary-reading-context.test.ts and workbench-documentary-continuity.test.ts. After correction, the tests exercised search, acquisition, Start, and the serialized Sources candidate context for the retained and current definitions. All 160 tests across six targeted suites passed with unchanged test timeouts. The first multi-suite run concurrent with typechecking reported four timeouts and an extra mocked submissions call in the test following a timeout. Both application and backend TypeScript checks, focused Biome checks, test duplication and the local backend publication passed. A paginated read-only check of all 2,427 current local source rows found three SEC framing candidates, none with an untagged numeric date. Historical outputs and other deployments were not audited.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v18-exa-sec-source-handoff-provenance revision=workbench-v18-working-tree messageId=1352 receipt=/home/abdwhb/.local/state/agent-stack/notify/eacefa8952d5892a3f3d8c065d9b8a12aa46e9541b0294106af9a59b9e434fc2.json -->

## SEC report field provenance correction, 2026-12-04

This resolves the third-party report-label issue left open in the preceding correction. In the failing Workbench v18 scenario, citing an otherwise undated third-party article containing a copied SEC form label saved revision 2. The same failure was reproduced from a stored capture carrying the old attribution. The original acquisition tests distinguished date kinds but did not exercise this citation through a framing write. Direct filing retrieval now permits the SEC field origin. An exact filing returned by Exa in the historical verification workflow identifies Exa as the source of the copy. A frozen filing identifies the replay as the source. Copies of a report label on third-party URLs remain readable without supplying event evidence.

The new and stored capture regressions exercise acquisition, contextual reading, citation and the persisted revision. The passage remains available, the event date is unknown, and the write is refused at revision 1. The direct SEC fixture retains April 9 as its event date, separately from the filing and the discovery estimate. A read-only scan of all 1,981 captures in the current local database found one structured SEC event attribution, on an SEC archive URL in a replay capture. The scan did not audit earlier framing revisions or other deployments.

All 198 tests across seven targeted suites passed in the final runs. An earlier concurrent run reported timeouts and follow-on failures; the affected suites passed with their original timeouts. The final two targeted regressions also passed after formatting. The local backend watcher published the change. The file-line check passed, and the focused Biome check reported one pre-existing non-null assertion in framingProvenance.ts. No live provider or paid qualification was run. The other cross-phase review findings remain separately tracked.

Application and backend TypeScript checks passed.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v18-sec-report-field-provenance revision=workbench-v18-working-tree messageId=1353 receipt=/home/abdwhb/.local/state/agent-stack/notify/762c344d18e5be26e1fd9bf00d1dcffce27939e6923b3dd0ff7933d7ca237552.json -->

## Cross-phase review corrections, 2026-12-04

The independent review covered phases 1–7. The corrections below supersede the open findings recorded in the two preceding updates. The analyst's SEC grant decision remains in effect.

| Contract | Observed verification |
| --- | --- |
| Documentary provenance | Search, Contents, capture, framing citations and the post-Start Sources context distinguish a provider estimate, the SEC filing date and the reported event. A third-party copy of an SEC label supplies no official event date. An absent or null Contents date preserves the document. Foreign or duplicate Contents matches produce no committed capture. |
| Date continuity | A second page quoting an older release retains the original document dates. Historical event and publication dates can coincide. Historical SEC imports keep a known publication when filing is unknown. Frozen SEC replay carries the corpus field as publication metadata through both historical reading and current acquisition. Invalid calendar dates do not rank ahead of valid filings. |
| Existing missions | Versioned search responses preserve the admitted result schema. New provenance accompanying older wire formats is stored with the retained outcome. All 1,700 active preparation keys in the baseline catalogue remain active. A reopened v16 mission completes a retained consultation, saves its program and replies using only the two configured profile keys measured on the same journey at commit b197014f. |
| Ordinary and qualification grants | With one ordinary reading, a new dossier acquires the SEC submission metadata and filing, uses its separate authorized Exa reading, then refuses the next Contents call before dispatch. Cancellation and a 429 response to submissions stop the filing request. An admitted qualification with one acquisition records only submissions. Two acquisitions permit both steps. Tests compare the run and campaign usage and the receipts, with zero simulated cost. |
| Clarification and advisory delivery | Workbench v19 and research-methods-v10 make clarification conditional on remaining ambiguity. Prior definitions and method packages remain available. Reordering unchanged observations preserves deduplication, while a changed date at the same URL changes the facts. Stale and unadopted evidence is excluded. A v18 worker yields after the save and before the next generation. The reopened worker receives the positive advisory and reads the chronology reference from its pinned package. |
| Saving under pressure | With oversize evidence the revision and receipt persist without advice. A malformed observation leaves a bounded diagnostic on the protected effect event. The native atomic save first failed a write budget of 28,770 bytes that admitted the same base save. The regression rolls back a measurement of that exact save, then verifies both its measured write-only limit and its combined read/write limits. |
| Advisory query cost | Against retained Convex test records, adding 100 irrelevant historical searches raised the original query from 7 to 107 documents and from 23,881 to 208,181 bytes. The indexed query read 5 documents and 21,928 bytes in both runs. Single local elapsed times were 5 and 18 ms before, 6 and 10 ms after. These samples establish read amplification and exclude production latency claims. |
| Qualification relay | Local fixture authorization is checked before reading the HTTP body and checked against the current run again after reading it. A refused client that leaves its body open receives an immediate response. The local credential is stripped before upstream dispatch. Valid payloads above the former 128 KiB limit remain covered. |

The verification uses local or deterministic provider responses. Quality on real model outputs for the dated CCC, NVIDIA and Adobe scenarios remains unqualified.

Final verification passed in one invocation of `VITEST_MAX_WORKERS=2 pnpm check`: 271 protocol tests, all 3,831 application tests in 370 files, application and backend typechecking, lint, formatting, documentation, skill package freshness and the production build. The earlier four-worker run exposed a stale v18 expectation and two profile-recovery timeouts. The expectation was corrected, and the original timeouts were retained. The local backend returned a competing-lead advisory for an existing fixture after the watcher published the index and functions. Test duplication against the seven-phase baseline and `git diff --check` passed. Advisory tool output included the existing TECH.md length, lint, large-file formatting and client bundle-size warnings.

<!-- notification project=agentic-resilience-workbench sender=Codex event=validation-complete key=framing-v19-seven-phase-review-corrections-verified revision=workbench-v19-working-tree messageId=1355 receipt=/home/abdwhb/.local/state/agent-stack/notify/c61ecbd10722d8845434610f02aa4a85ed22e7ecadba623ca9cc06e0e4753a35.json -->
