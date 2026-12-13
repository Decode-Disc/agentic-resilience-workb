---
date: 2026-12-03T11:16:46+01:00
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: 7c43a45377f4fc31db56690775acda4bebab20e1
topic: "Framing v16 Qualification Corrections"
type: research
tags: [research, framing, qualification, documentary-dates, execution]
status: complete
flow: tdd
---

# Research: Framing v16 Qualification Corrections

## Research Question

1. How does the qualification relay forward model requests, which limits apply, and what do relay tests cover?
2. How do Exa search and Contents, SEC submissions and filings, HTML metadata, and datelines become stored dates and publication aliases?
3. How does reconciliation recognize, compare, and retain dates across Workbench and Sources, and what do existing tests exercise?
4. How are operation successes produced, validated, journaled, replayed, fingerprinted, and rendered? What metadata accompanies success?
5. How are immutable skill packages built, bound, and read by current and older missions?
6. What search, read, citation, and date evidence can the candidate-save transaction access?
7. How do retained transport artifacts reach automated review, and where are the lead-handling and recency checks defined?

## Research Methodology

This document describes the current system using facts from code, tests, and available documentation. Open questions identify behavior that remains to be traced or understood.

Line references refer to the working tree at the recorded revision, which already had local edits, including in the qualification runner. Test findings are from source inspection. No Vitest suite or live qualification was run.

A deterministic Node probe ran `node -e 'console.log(new Date(Date.parse("2026-02-30")).toISOString())'`. It returned `2026-03-02T00:00:00.000Z`. Running `node -e 'console.log(new Date(Date.parse("2026-03-01T12:00:00")).toISOString())'` with `TZ=UTC` and `TZ=Africa/Lagos` returned `12:00Z` and `11:00Z` respectively. These probes exercise the parser primitive used at `convex/integrations/exa.ts:553`.

## Summary

The native model request enters the evaluation relay as an outbound HTTP body. The relay independently refuses bodies above 128 KiB while buffering them, before provider dispatch. The retained lot ledger records that refusal. The response path measures non-SSE bodies against a separate 1 MiB bound and streams SSE without that cumulative byte check. (`convex/integrations/piMission.ts:1251`, `scripts/evaluations/workbench-browser/relay.mjs:270,575`, lot-1 `ledger.jsonl:53`)

Date reconciliation keeps publication, filing, and event evidence separate and suppresses its compatibility alias when the selected group conflicts. The Exa search adapter can lose calendar, offset, and precision information before reconciliation sees it. In particular, a date carried by a search lead for a SEC URL can bypass SEC submissions and later be labelled as a SEC filing field. (`convex/domain/documentDates.ts:118,151`, `convex/integrations/exa.ts:553`, `convex/workbenchPublicContext.ts:58,185,310`, `convex/workbenchPublicContextActions.ts:57`)

The candidate-save path validates displayed references against their adopted documentary reads and committed captures. Qualification examines a wider record, including search results and subsequent reads, through case-defined semantic checks and indexed evidence. Successful operation values and immutable skill resources have separately versioned contracts. (`convex/domain/framingProvenance.ts:166,880`, `scripts/evaluations/workbench-browser/campaign-assessment.ts:412`, `convex/execution/operationResults.ts:105`, `convex/execution/agentSkills.ts:15`)

## Detailed Findings

### 1. The relay refuses oversized request bodies before provider dispatch

```text
Pi native invocation
  fixture relay lookup → OpenRouter chat URL check → strip authorization
  attach invocation ID, generation, and SHA-256 of body → loopback POST
    relay reads body under 131,072-byte limit
    validate correlation, frozen route, authority and qualification gates
    retain request → dispatch upstream under remaining authority
    retain upstream response → deliver stream → settle terminal usage
```

The native fetch wrapper takes the relay route only when the fixture query supplies an origin. The relay validates the dispatch marker and can return a correlated non-dispatch acknowledgement. The request bound protects local buffering of the serialized request. The code places that guard before parsing, retaining a numbered request, or forwarding upstream. The dated lot records `refused_before_dispatch` with `Input byte bound` at 02:59:09 UTC. That entry records a local decision. (`convex/integrations/piMission.ts:1251–1300`, `scripts/evaluations/workbench-browser/relay.mjs:270–293,355–383,490,539–555,825–844`, lot-1 `ledger.jsonl:53`)

| Boundary | Effective constraint and purpose |
| --- | --- |
| Relay request | `relayRequestMaxBytes = 131_072` bounds inbound buffering. Its definition and use provide no provider or platform derivation. (`convex/resourcePolicy.ts:468`, `scripts/evaluations/workbench-browser/relay.mjs:270`) |
| Relay supervision | 20 s gate wait and 25 ms polling govern the controlled gate. The 15 s refusal cooldown governs recovery admission. Upstream timeout uses remaining dispatch authority. (`convex/resourcePolicy.ts:465–467`, `scripts/evaluations/workbench-browser/relay.mjs:555,623,653,721–726`) |
| Remaining tooling policy | Command, browser, backend, observation, capture and recovery clocks govern evaluation orchestration. Observation polling and export concurrency govern collection. Published snapshot bytes and worktree lookup buffer constrain retained inspection and subprocess output. Assessment submit attempts and delay govern retry. These settings serve the evaluator's work around model generation. (`convex/resourcePolicy.ts:430–472`, `scripts/evaluations/workbench-browser/campaign-review.ts:211–212`) |
| Model responses | Relay and shared model fetch bound non-streaming bodies to 1 MiB. Relay retains SSE chunks, forwards with backpressure, and still keeps chunks for final parsing. An SSE stream can therefore exceed the non-streaming bound while consuming relay memory and disk. (`convex/resourcePolicy.ts:380`, `convex/integrations/modelTransport.ts:343`, `scripts/evaluations/workbench-browser/relay.mjs:575–607`) |
| Automated reviewer | Evidence file and page byte limits protect untrusted archive reads. The transport counts received bytes for diagnostics and screens SSE around terminal events. The review deadline comes from the authorized limits and retained expiry. (`scripts/evaluations/workbench-browser/campaign-review.ts:535–568,986,1271,1422,1475–1487`) |
| Convex RPC and storage | Published Convex limits give up to 5 MiB of arguments for Node actions, 16 MiB for other function arguments and return values, and 4 MiB for scheduled arguments. These apply at Convex boundaries. Pi builds the relay body inside the action and sends it with fetch. Workbench fragments large retained model text at persistence. (`convex/integrations/piMission.ts:1251–1289`, `context/TECH.md:72`). [Convex limits](https://docs.convex.dev/production/state/limits) |

#### Testing Patterns

The relay suite drives the real relay against controlled upstream responses and retained protocol fixtures. It exercises early SSE delivery, local refusal and correlation, remaining authority, restart and cost ledger behavior, terminal and interrupted streams, responses above 1 MiB for SSE, and rejection above the non-streaming bound. The test titles inspected include no dedicated 128 KiB request boundary case. (`src/__tests__/config/workbench-relay.test.mjs:63,79,277,299,408,606,628,908,933,1010`)

### 2. Date provenance depends on the ingress and can change at the SEC URL boundary

| Ingress | Current conversion and label |
| --- | --- |
| Exa search | HTTP client accepts string `publishedDate`. Adapter applies bare `Date.parse` and a finiteness check. The search result exposes ISO date or null. Selecting by search ID and index reparses that retained value. Bare parsing can normalize an impossible calendar day and interpret an offset-free timestamp in the host timezone. (`convex/integrations/exaSearchClient.ts:71`, `convex/integrations/exa.ts:553–561`, `convex/workbenchPublicContextActions.ts:173–185,446–451`, `convex/workbenchPublicContext.ts:185–198,310–312`) |
| Exa Contents | For a selected search lead, acquisition keeps only the matching result's `text`; `publishedAt` stays the value carried by the reference from search, so a Contents date is never read on that path. Replay parses the frozen document's `publishedAt` with `Date.parse`. (`convex/sourceCaptureActions.ts:1254–1269,1310–1325`) The legacy combined verify path instead dates its truncated text using the search candidate timestamp. Workbench converts a numeric timestamp into `metadata/publishedAt` for a non-SEC URL and `sec_field/filingDate` for a SEC filing URL. (`convex/sourceCaptureActions.ts:1253–1269`, `convex/workbenchPublicContextActions.ts:57–95,470–497`) |
| SEC submissions | `secFilingPublicationTime` matches CIK and accession, requires ISO calendar-day syntax, and compares the parsed UTC day against the original. Sources discovery also builds an alias from the filing row with a finite-time check. `framingSecReadInput` admits the submissions step only when the reference has no `publishedAt`. A selected lead can populate that field before lookup. (`convex/integrations/sec.ts:379–395`, `convex/sourceDiscoveryActions.ts:36–44`, `convex/workbenchPublicContext.ts:58–68,310–312`, `convex/workbenchPublicContextActions.ts:382–390`) |
| HTML metadata | `extractHtmlPublicationEvidence` recognizes publication metadata, checks ISO day by round trip, and parses dated timestamps in its explicit accepted format. The evidence retains metadata field and raw value for reconciliation. (`convex/integrations/evidenceNormalization.ts:11–83`, `convex/sourceCaptureActions.ts:1228–1234`) |
| Document text | Wire datelines become publication-day `dateline` evidence. An explicit SEC report header becomes event-day `sec_field` evidence. Calendar check occurs after constructing the ISO date. (`convex/domain/documentDates.ts:51–60,77–116`) |

Workbench initial reads compute dates from acquired text and metadata before replacing the displayed excerpt with the requested page. The successful read result carries the date groups and an ISO alias where available. Sources capture records document dates alongside source metadata, and verified read projection computes a numeric or null alias. `recordedDocumentDate` treats filing dates and UTC midnight as day precision, so an original exact midnight is indistinguishable from a day-only timestamp at that boundary. (`convex/workbenchPublicContextActions.ts:64–95,117–149,332–359`, `convex/sourceCaptureActions.ts:777–807`, `convex/domain/sourceRetrievalPolicy.ts:27–103`, `convex/domain/documentDates.ts:162–175`)

#### Testing Patterns

The Workbench Convex integration suite supplies controlled SEC and public retrieval responses. It exercises one versus two reading grants, selected SEC leads that skip submissions, and dated search results returned before document reads. (`src/__tests__/convex/integrations/workbench-public-context.test.ts:213,233,430,1523`)

### 3. The reconciler scans the whole supplied string and retains conflicts by date role

The patterns match Globe Newswire and Business Wire line forms and the SEC earliest-event header. Month names accept the full name or first three letters and an optional period. Global matching visits every matching line or header anywhere in the supplied string. Each group combines metadata, previous evidence and matched text, filters invalid ISO calendar values, and deduplicates exact evidence objects. `validDate` checks calendar round trip and finite parsing. Its generic instant check does not independently require an explicit offset. (`convex/domain/documentDates.ts:51–60,73–129`)

| Evidence in one role | Result |
| --- | --- |
| No valid evidence | Unknown and no alias. |
| Distinct parsed instant times | Conflict and no alias. |
| At least one day item and differing literal ISO day prefixes | Conflict and no alias, even if an offset changes the UTC day. |
| Compatible evidence | Known. Alias chooses the first instant, otherwise the first day. |

The day comparison uses the first ten characters of each evidence value. Instants compare epoch milliseconds. Publication, filing, and event groups are independent. (`convex/domain/documentDates.ts:118–159`)

| Consumer | Text scope and prior evidence |
| --- | --- |
| Workbench first directed read | Uses all acquired text before constructing the visible page result. (`convex/workbenchPublicContextActions.ts:332–359`) |
| Workbench continued or legacy read | Continued reads pass a page excerpt plus retained dates; legacy fallback can use the prior excerpt. Combined verification passes a trimmed character-limited excerpt. (`convex/workbenchPublicContextActions.ts:270–325,489–497`) |
| Sources capture and approved reading | Capture adds evidence from acquired text when committing the source. Shared retrieval policy combines verified text and prior document dates and derives alias from filing or publication according to source origin. (`convex/sourceCaptureActions.ts:777–807`, `convex/domain/sourceRetrievalPolicy.ts:79–103`) |
| Saved material | Uses the read result's dates where present. Legacy reconstruction uses the saved excerpt, prior document metadata, and any legacy event alias. (`convex/domain/savedMaterial.ts:127–168`) |

#### Testing Patterns

Pure tests call the actual reconciler with inline metadata and text. They cover conflicts, independent date roles, agreeing day and instant precision, repeated compatible datelines and malformed markers. Workbench integration tests additionally cover HTML versus stored dates, acquisition text across page boundaries, and excerpt continuity without reacquisition. (`src/__tests__/convex/integrations/document-dates.test.ts:4,51,91`, `src/__tests__/convex/integrations/workbench-public-context.test.ts:685,1116,2185,2218`)

### 4. The journal retains a typed success value and the model sees its decoded value

```text
operationSuccess(schema, value, accounting metadata)
  semantic validation → valueJson
observeOperationOutcome → object value at the observation boundary
validateOperationExecutionResult → envelope validation and valueJson
operation settlement → retain observation → validate/adopt or retain refusal
Pi tool reply → modelOperationOutcome → {"kind":"success","value":...}
```

The producer checks the canonical Convex validator where registered, then parses through Zod and forbids stripping/coercion. The execution envelope accepts an object value for a runtime success, rejects a runtime peer supplying `valueJson`, serializes the value and validates outcome and optional history-read receipt. The settlement path can retain an observed outcome that fails adoption. Replay returns the adopted outcome or re-enters adoption for a retained effect as appropriate, and Pi renders through the same model projection. (`convex/execution/operationResults.ts:11–40,88–110`, `convex/execution/executionProtocol.ts:525–573`, `convex/execution/operations.ts:782–834,1567–1651,1759,1998–2020`, `convex/integrations/piMission.ts:427,481,581`)

Success permits schema-declared information in `value` and envelope metadata including `captureId`, `progressKey` and `progressKeys`. Progress keys accumulate under mission accounting and affect subsequent progress observations. The model success projection emits kind and decoded value only. `operationDiagnostic` contributes guidance for a non-success outcome carrying a code. The history-read receipt also lives outside the rendered success value. (`convex/execution/operationResults.ts:27–40`, `convex/execution/missionData.ts:42–46`, `convex/execution/invocationResponseAdoption.ts:931`, `convex/execution/agentDefinition.ts:371–410`)

Preparation hashes stable draft-7 result schema representations, including the canonical Convex validator when present. Commit `deadc681` preserved nested primitive union fingerprints through `anyOf` normalization during dependency changes. The prepared contract key belongs to the resolved operation for the pinned definition version. A validator change can alter that key. The definition version is separately declared and resolved by ID/version. (`convex/execution/operationResults.ts:43–85,113–122`, `convex/execution/agentDefinition.ts:293–312`, `convex/execution/operations.ts:225,1567`, `convex/domain/workbenchAgent.ts:1264–1273`)

#### Testing Patterns

The contract suite combines registered-definition inspection with Convex integration fixtures for malformed success, wrong-table IDs, fingerprint identity, and native settlement replay. The operation effects suite exercises historical and current framing callers, effect receipt recovery, and stale edits through the execution boundary. (`src/__tests__/convex/execution/operation-result-contracts.test.ts:32,37,54,97,402,445`, `src/__tests__/convex/execution/workbench-operation-effects.test.ts:365,427,633,785`)

### 5. A mission's definition pins a skill package with immutable paths and content

The packaging script takes an explicit `--package-id` with default `research-methods-v7`. It collects sorted Markdown under the two skill directories and shared references, rejects escapes and symlinks, checks relative links, and uses Pi's loader to validate skill metadata. Each skill admits its own subtree plus shared references. Resources use versioned virtual absolute paths and SHA-256 of their text. The package hashes JSON containing ID, catalogues, paths and resources. Existing IDs must match byte-for-byte after serialization of the package object and a new ID appends to the retained list. (`scripts/sync-agent-skills.ts:24–141`, bundle `convex/integrations/agentSkillPackages.json`)

Workbench's definition binds package ID and skill name. `read_skill` resolves relative paths from the bound skill directory, checks exact membership in that skill's paths, verifies package and resource hashes, and pins the package/path/hash for the scheduled reader. Offset and limit are one-based line coordinates with positive integer validation. An older mission resolves its original binding through its pinned definition while both definition and package remain supported. Adding a package alone changes neither binding nor resource contents for those missions. (`convex/domain/workbenchAgent.ts:1131,1159,1207,1247,1268`, `convex/execution/agentSkills.ts:15–38,83–155`, `context/TECH.md:64`)

#### Testing Patterns

Packaging tests invoke the real script with fixtures and cover determinism, exclusion of developer resources, invalid metadata, resource escape and immutable replacement. Execution tests inspect current and retained bindings and catalogues. (`src/__tests__/config/agent-skill-packaging.test.mjs:8,65`, `src/__tests__/convex/execution/agent-skills.test.ts:40,56`)

### 6. Candidate save resolves displayed passages without enumerating the turn's leads

| Evidence | What the save path has |
| --- | --- |
| Search leads | The search operation issues an adopted result with search ID, indexed candidates and date or null. A directed read resolves `{searchId,index}` under the current request/message authority. Candidate save does not enumerate search results or compare dispositions for the whole turn. (`convex/workbenchPublicContextActions.ts:173–185`, `convex/workbenchPublicContext.ts:185–198`, `convex/domain/framingProvenance.ts:880–987`) |
| Reads and adoption | A documentary reference resolves to a displayed passage and issuing operation. Validation uses the issuer pin, message/instruction authority, generation and excerpt. It also resolves a committed capture in the dossier and compares capture ID, source ID, content hash and document metadata. Date groups are reachable through the cited document/capture. A policy can require the issuer's input to be `read_in_context`. (`convex/domain/framingProvenance.ts:146–243`) |
| Candidate payload | Stores ID, label, candidate question IDs and reference strings. No independent date field is assembled on the candidate. Changed associations require fresh documentary references. The save checks unique candidate IDs and complete question partition. An unchanged association can carry forward across an edit under the comparisons shown in the function. (`convex/domain/framingProvenance.ts:880–987`, `convex/domain/framingCore.ts:465`) |
| Older public reading associations | Uses read IDs or lookup request ID plus reference indexes and verifies the read/verify operation kind and current authority. This is a separate association path from the candidate's displayed documentary references. (`convex/domain/framingProvenance.ts:246–365`) |

The current save's atomic effect can query its citation records in the same transaction. A search request-to-read relation follows the read's candidate locator when it has one. A displayed reference follows the read issuer and capture. Those two joins serve different entry points and do not by themselves supply a list of all examined and unexamined leads. (`context/TECH.md:66`, `convex/workbenchPublicContext.ts:185–198`, `convex/domain/framingProvenance.ts:166–243,880–987`)

#### Testing Patterns

Workbench public-context integration tests cover selecting one retained destination, continued pages, invalid locators, stale edits and cancellation. Operation effects tests cover atomic write receipts and analyst authority using retained mission state. The framing method describes examining relevant competing recent leads. The transaction loop validates citations and the question partition. (`src/__tests__/convex/integrations/workbench-public-context.test.ts:605,685,829,917,1649`, `src/__tests__/convex/execution/workbench-operation-effects.test.ts:427,633,785`, `agent-skills/workbench-framing/SKILL.md:22`, `convex/domain/framingProvenance.ts:916–987`)

### 7. The automated reviewer uses indexed evidence and case-declared semantic checks

Relay retains numbered requests, upstream SSE and delivered SSE. Subsequent model request bodies can contain earlier tool replies rendered by Pi. Upstream SSE carries generated tool calls and response material. A refused request at the input byte guard appears in the ledger before the numbered request artifact is created. The retained lot contains numbered request and upstream files, an evidence index and review outputs. (`scripts/evaluations/workbench-browser/relay.mjs:270,490,582–602,825–844`, `convex/integrations/piMission.ts:427,481`, lot-1 `ledger.jsonl:53` and `evidence-index.json`)

Campaign assessment freezes revision-addressed evidence indexes and supplies indexed request, upstream and related artifacts per call. The reviewer accesses archived evidence through bounded reads. The case manifest declares the two checks below, and assessment carries scenario checks forward by ID. These are semantic judgments against the evidence, with definitions in the fixture manifest. (`scripts/evaluations/workbench-browser/campaign-assessment.ts:82–127,134,412–426`, `scripts/evaluations/workbench-browser/campaign-review.ts:1271,1475–1487`, `scripts/evaluations/workbench-browser/fixtures/framing-dated-20261202/manifest.json:465–470`)

| Check | Evidence it asks the reviewer to compare |
| --- | --- |
| `returned-leads-handled` | Plausible competing search leads against subsequent examination or an evidence-based explanation for leaving them unresolved. |
| `recency-claim-supported` | Claims of recency against supported event and publication dates and the request date, preserving unknown dates. |

#### Testing Patterns

Reviewer tests drive retained fixtures and controlled provider transports. They check that each declared scenario check reaches the reviewer request and that an investigator reads the response before a failed or inconclusive verdict. The archived lot supplies historical evidence of the reviewer output. It does not establish how a new reviewer run would judge identical evidence. (`src/__tests__/config/qualification-campaign-reviewer.test.mjs:531,633,787,848,961`, lot-1 `automated-review-assessment.json`)

## Code References

Key files, grouped by responsibility.

- **Transport and qualification** — `convex/integrations/piMission.ts:1251`, `convex/integrations/modelTransport.ts:343`, `convex/resourcePolicy.ts:380,430`, `scripts/evaluations/workbench-browser/relay.mjs:270`, `scripts/evaluations/workbench-browser/campaign-review.ts:1475`, `scripts/evaluations/workbench-browser/campaign-assessment.ts:412`.
- **Date ingress and projection** — `convex/integrations/exaSearchClient.ts:71`, `convex/integrations/exa.ts:553`, `convex/integrations/sec.ts:379`, `convex/integrations/evidenceNormalization.ts:11`, `convex/sourceDiscoveryActions.ts:36`, `convex/sourceCaptureActions.ts:777,1253`, `convex/domain/documentDates.ts:64`, `convex/domain/sourceRetrievalPolicy.ts:79`, `convex/domain/savedMaterial.ts:127`.
- **Operation contracts, skill binding and candidate provenance** — `convex/execution/operationResults.ts:27`, `convex/execution/executionProtocol.ts:525`, `convex/execution/operations.ts:1567`, `convex/execution/agentDefinition.ts:371`, `scripts/sync-agent-skills.ts:24`, `convex/execution/agentSkills.ts:30`, `convex/domain/framingProvenance.ts:166,880`.

## Architecture Documentation

Convex owns durable authority, policy and adoption. Pi owns the native model/tool loop. The evaluation relay intercepts a fixture-only native request and the evidence reviewer consumes retained artifacts outside the application state machine. The technical contract describes execution pinning, leases and operation settlement. The November requalification documents a separate historical response-retention and date-presentation observation. (`context/TECH.md:7–9,64–72`, `convex/integrations/piMission.ts:1251–1289`, `docs/verification/2026-11-19-framing-harness-requalification.md:34,42`)

## Open Questions

- What was the full serialized size and invocation identity of the refused request? The guard fires before parsing correlation or retaining the numbered request, and the inspected ledger entry gives the reason without that measurement. (`scripts/evaluations/workbench-browser/relay.mjs:270–293,490`, lot-1 `ledger.jsonl:53`)
- What independent HTTP request ceiling, if any, applied to the exact upstream route in this lot? The observed refusal precedes upstream I/O. The deployed local Convex image's exact argument limits were not exercised. (`scripts/evaluations/workbench-browser/relay.mjs:270–274,539–555`)
- How completely can the archived reviewer trace each returned lead through all later request revisions when an intermediate response or a rejected request has no complete artifact? The index maps available artifacts and the refusal entry cannot supply the missing turn body. (`scripts/evaluations/workbench-browser/campaign-assessment.ts:412–426`, lot-1 `ledger.jsonl:53`)
