---
date: 2026-12-02T14:50:00+01:00
repos:
  - identifier: "decode-disc/agentic-resilience-workb"
    sha: 7ee0a681811e42282d132babb4acb8ee8f22eca2
topic: "Workbench framing conditions, lead dates, rationales and qualification measurement"
type: research
tags: [research, workbench, framing, conditions, dates, qualification]
status: complete
flow: design-discussion
---

# Research: Workbench framing conditions, lead dates, rationales and qualification measurement

## Research Question

1. How does a framing condition flow end to end, and what does each consumer display or send?
2. Which propositions does a condition carry, and how do historical formats constrain it? What hypotheses did the retained lots save?
3. How are definition versions, skill packages, Pi input profiles and pinned conversations tied together?
4. How do lead dates travel from the search provider to the model, live and in replay?
5. What contract governs question rationales, and which instructions separate a source statement from interpretation?
6. How is a qualification lot judged, and what did the recent CCC lots report?
7. Which earlier reports and artifacts addressed these defects, and what did they decide?

## Research Methodology

This document describes the current system using facts from code, tests, fixtures, reference documents and the four retained CCC lots. Lot evidence was read from local scratch files: `ccc-product-aligned`, `ccc-v15`, `ccc-v15-blocked` and `ccc-v15-fix`. No checks were run. Test claims come from reading test files.

## Summary

A condition is one free-text `hypothesis` string plus a `public` citation basis, stored per question. Every downstream consumer reads only that string, and most render it as `If <hypothesis>, <question>`. The citations reach only the Workbench model and the save receipt; no analyst surface and no Sources input shows them beside the hypothesis. The schema has no separate slot for the candidate event, the analyst's intended meaning or the branch of inquiry. The rendering, the test fixtures and the instructions also pull in different directions:

- the test fixtures pin "The analyst means …";
- `SKILL.md:18` forbids that phrasing;
- `framingContractCorrections` frames a condition as "a possible event or interpretation of the request".

The live Exa path forwards a lead's `publishedDate` when Exa returns one. The frozen CCC replay corpus carries no `publishedAt` on any lead, although the original readings had one for the Collision Repair Mag lead (2026-11-13) and for two issuer pages. The dates were dropped when the corpus was assembled. An undated lead simply lacks the key: nothing tells the model the date is unknown. The Collision Repair Mag lead was returned three times in the v15-fix lot and never read. Its byline ("CRM Editor November 13, 2026") also matches no date parser, so reading it would not have yielded a date.

A rationale is a required non-blank string with no citation field and no semantic check. It reaches the analyst UI, the Workbench model's context and the Sources model projection, but not the research plan. The only instruction aimed at rationales concerns the unresolved event. The general rule that separates a source statement from interpretation targets conversational explanations.

Qualification lots are judged on bare check identifiers with no written definition. The reviewer derives meaning from `PRODUCT.md` and the skills, and receives the mandate objective verbatim. Every recent lot was n=1 on one case. `readings-and-claims-grounded` and `preset-and-uncertainty-handling` failed in all four, each time for a different stated reason. Since v6, every Workbench version has added rules for the same three defect families. v14 is the only version that added a server-side guarantee: public-only condition bases.

## Detailed Findings

### 1. A condition is one hypothesis string whose citations never reach the analyst or Sources

```mermaid
flowchart LR
    M[Workbench model] -->|adjust_framing grouped conditions| W[prepareAttributedFraming]
    W -->|unfold per question| S[(framingRevisions.eventBasis.conditions)]
    S --> FQ[framingQuestionCondition → hypothesis only]
    FQ --> RP["research plan: If H, Q"]
    FQ --> RC["research context brief: If H, Q"]
    FQ --> SN["Sources initial needs: If H, Q"]
    FQ --> SP["Sources projection: condition = H"]
    FQ --> UI["Start card: Condition ▸ H"]
    S -->|full basis + passages| WC[Workbench model context]
```

**Write.** The v14+ `adjust_framing` input carries grouped `conditions: [{questionIds, hypothesis, basis: {kind: "public", references}}]` (`convex/domain/framingContracts.ts:29-43`). `prepareAttributedFraming` (`convex/domain/framingProvenance.ts:711-857`) checks the following:

- an exhaustive, disjoint partition of the questions;
- a non-blank hypothesis;
- fresh documentary references, unless nothing changed.

It then unfolds each group into per-question `{questionId, hypothesis, basis}`. No code inspects what the hypothesis says. Direct analyst edits drop the condition of any question whose text changed (`framingProvenance.ts:898-919`).

**Store.** `framingRevisions.eventBasis` uses the stored union `framingEventBasis` (`convex/schema.ts:352`; `framingContracts.ts:107-115`), which holds per-question conditions only.

**Read.** `framingQuestionCondition` returns `{hypothesis}` and discards the basis (`convex/domain/framingCondition.ts:11-20`).

| Consumer | Sends or displays | Citations beside it |
| --- | --- | --- |
| Research plan (`convex/researchPlanning.ts:78-87`) | `prompt: "If <H>, <Q>"` | No |
| Research context brief (`convex/domain/researchContext.ts:26-38`; reused by source selection, preparation and inspection) | `"If <H>, <Q>"` lines | No |
| Sources initial needs (`convex/domain/sources.ts:312-333`) | `information: "If <H>, <Q>"` | No |
| Sources model projection (`convex/domain/sourcesAgent.ts:565-585`) | `{...question, condition: H}` | No |
| Start program card (`src/components/workspace/start/start-screens.tsx:1013-1019`) | collapsed "Condition" → `<p>{H}</p>` under the clean question | No |
| Stage overview `FramingDialog` (`start-screens.tsx:1440-1446`) | `` `Condition: ${H}` `` | No |
| Workbench model context (`convex/domain/workbenchContext.ts:129-190`) | full `eventBasis`, resolved condition passages, receipt citations | Yes, model only |

The reference documents describe a condition as follows:

- `PRODUCT.md:51`: "Include clearly conditional lines of inquiry when choosing between them would change what Sources investigates."
- `PRODUCT.md:115`: "Hypothesis: A plausible proposition requiring investigation."
- `context/TECH.md:175`: v14 conditions carry "a hypothesis and a `public` basis of displayed passage references". Under v15 the hypothesis is stated "as the candidate event, never as the analyst's intent".

#### Testing Patterns

`src/__tests__/convex/execution/workbench-framing-attribution.test.ts` pins:

- the research-plan, Sources-needs and projection rendering (`:813`, expecting `` `If ${hypothesis}, …` `` at `:883`, `:905` and `:914`);
- grouped unfolding (`:643`, `:954`);
- the direct-edit drop (`:409`);
- historical prefix disclosure (`:1233`).

Other tests:

- research context brief: `src/__tests__/convex/sources/research-context.test.ts:72,82`;
- Start card: `src/__tests__/components/workspace/start-screens.test.tsx:454` and `connected-start-workspace.test.tsx:1961,1983`.

No test covers the `FramingDialog` condition line.

### 2. The `If` rendering and the instructions disagree on what a hypothesis is

A condition has no structure separating three propositions:

| Proposition | Where it can live today |
| --- | --- |
| The candidate event's identity and facts | the `hypothesis` string, constrained by the public citation rule |
| Which interpretation the analyst intended | the same string; no field and no citation can establish it |
| The branch of inquiry to pursue | the same string, plus implicitly the question text |

Four sources shape the wording and disagree:

| Source | Says |
| --- | --- |
| `formatConditionalQuestion` (`framingCondition.ts:23-30`) | renders `If ${hypothesis}, ${text}`, so the string must read as an `If` clause |
| `framingContractCorrections` (`convex/domain/workbenchAgent.ts:1088`, always sent v6–v15) | "A conditional question distinguishes a possible event **or interpretation of the request** …"; "A condition hypothesis citing … may state only actors, dates and mechanisms present in those adopted passages." |
| `agent-skills/workbench-framing/SKILL.md:18` (v6 package) | "State a condition's hypothesis as the candidate event, never as what the analyst meant …" |
| Test fixtures (`workbench-framing-attribution.test.ts:62-63`; `research-context.test.ts:12`; `start-screens.test.tsx:454`) | "The analyst means the July 2024 reinspection launch …" |

The worked case at `agent-skills/workbench-framing/examples/worked-cases.md:51` uses an event sentence: "Partner access to the scheduling API opened on August 6, 2026". Rendered through the `If` template, that becomes "If Partner access … opened on August 6, 2026, <question>".

**Historical constraint.** v5–v13 wrote `If <hypothesis>, ` into `question.text` (`framingProvenance.ts:627-658`). The readers detect that prefix only by exact `startsWith` (`framingCondition.ts:29,44`). Changing a stored v5–v13 hypothesis string would therefore re-prefix its text. Stored revisions from every version must keep validating against `framingEventBasis`. No migration exists and no other parser reads `If `.

**Saved wordings in the retained lots** (each lot saved one `adjust_framing` call):

| Lot | Version | Saved hypothesis (opening) | Class |
| --- | --- | --- | --- |
| ccc-product-aligned | v14 / research-methods-v5 | "On October 15, 2026, CCC announced a definitive agreement to be acquired …"; "On July 30, 2024, CCC launched CCC Intelligent Reinspection …" | event fact |
| ccc-v15 | v15 / v6 | "The announcement referenced in the request is either … or …; the economic effect … depends on which event the analyst means." | intent + branch |
| ccc-v15-blocked | v15 / v6 | "The analyst means the July 30, 2024 launch of CCC Intelligent Reinspection …" | intent |
| ccc-v15-fix | v15 / v6 | "The announcement the analyst refers to is CCC's October 15, 2026 announcement …"; "The announcement the analyst refers to is the July 30, 2024 launch …" | intent |

In the v15 lots the question texts also restate the event, for example "With the acquisition announced on October 15, 2026 …".

**What the model had in context at the saving turn.** The `research-methods-v6` package was re-edited before publication, so the three v15 lots did not receive the same skill bytes:

| Lot | Skill read | `SKILL.md:18` rule in context | "interpretation of the request" sentence in context | Worked case read | Hypothesis |
| --- | --- | --- | --- | --- | --- |
| ccc-v15 | yes | no (earlier v6 bytes) | yes | no | intent + branch |
| ccc-v15-blocked | yes | no (earlier v6 bytes) | yes | no | intent |
| ccc-v15-fix | yes | **yes** (request-9) | yes | no | intent |

In ccc-v15-fix the rule "never as what the analyst meant" was in the request that produced the save. The model still wrote "The announcement the analyst refers to is …". The worked case with the event-phrased hypothesis was never loaded in any lot.

### 3. One definition version number selects the skill package, the tool schema and the input-profile key

Adding Workbench vN touches these owners:

```text
framingContracts.ts:148-154         version constant
workbenchAgent.ts                   definition spreading v(N-1); replaceRetained() for inherited text
agentCatalog.ts:55-64, 159-181      current definition; previous moves to supportedDefinitions()
agentAuthorityCatalog.ts:138-161    currentVersions + bindings entry
workbenchContracts.ts:534-570,      version predicates (supportsFramingAttribution,
savedMaterialOperations.ts:308-340    supportsFramingWriteReceipt, savedMaterialBinding, …)
scripts/sync-agent-skills.ts:28     default package id → pnpm agent-skills:sync → agentSkillPackages.json
piInputProfiles.json (+ catalog)    UPDATE_PI_INPUT_PROFILES=1 … pi-input-capacity.test.ts
```

- **Pinning.** A conversation stores `definitionVersion` at creation (`convex/execution/conversations.ts:151-163`). It resolves through that stored version forever (`agentCatalog.ts:212-240`). A version missing from `supportedDefinitions()` fails with `definition_version_conflict`. v12 and v13 were retired this way, by removal in commit `79261fe5`. Their stored revisions stay readable through the stored union.
- **Skill packages are immutable.** Changing an existing package id's content throws "Immutable package changed; select a new package ID" (`scripts/sync-agent-skills.ts:124-126`). Runtime reads re-check package and resource hashes (`convex/execution/agentSkills.ts:15-39,135-156`).
- **Profiles.** `piInputProfileKey` hashes the version, the instructions, the tool JSON schemas and the result contracts (`convex/integrations/modelInput.ts:352`). Any schema or text change needs regenerated profiles. Superseded keys move to `retainedProfiles`.
- **Schema changes.** v14 set the precedent. A new request-only input shape (`attributedOpenEventInput`) is offered through a version predicate (`workbenchContracts.ts:167-174`) and unfolded into the unchanged stored union, so no `schema.ts` change was needed. A new stored field would instead require widening `framingEventBasis`, and every reader of the stored union would see it.

#### Testing Patterns

- `src/__tests__/convex/execution/agent-definition-selection.test.ts`: `:13` current version 15; `:207` retired v13 refuses resume.
- `agent-skills.test.ts`: bindings `:40`, v15/v14 method `:56`, package presence `:135`, package tampering `:957`, retained-instruction sha256 snapshots `:1145`.
- `src/__tests__/config/agent-skill-packaging.test.mjs`: `:8`, `:65`.
- `pi-input-capacity.test.ts`: `:277`, `:610`, `:681`, `:767`, `:830`.
- Shape guards:
  - `workbench-framing-attribution.test.ts:380`: grouped input is not a stored shape;
  - `workbench-framing-receipts.test.ts:1502,1563`: grouped input refused on historical versions.

### 4. Lead dates reach the model only when Exa or a wire dateline supplies them

```text
search_public_context
  live:   Exa publishedDate → Date.parse → candidate.publishedAt?   (convex/integrations/exa.ts:553-561)
  replay: framingReplay.documents[i].publishedAt?                    (convex/workbenchPublicContextActions.ts:233-247)
  → model sees {url, title, publisher, publishedAt?: ISO, reference}
    (key omitted when unknown; no "unknown" marker)                  (workbenchPublicContextActions.ts:433-449)

read / acquire
  documentDates({metadata, text})                                    (convex/domain/documentDates.ts:65-153)
    GLOBE NEWSWIRE dateline | BUSINESS WIRE dateline | SEC "Date of Report"
  → model sees dates.{publication,filing,event}.status known|unknown|conflict, null when unknown
```

**The frozen CCC corpus has no lead dates.** The replay document schema makes `publishedAt` optional (`convex/qualificationCampaignPolicy.ts:241-251`). The CCC corpus (`materialHash 9b040350…0caa`) is shared by `fixtures/framing-attribution-20261130` and `fixtures/framing-product-aligned-20261201`. It comes from `native-task-methods-20261119/provenance.json`, whose CCC entries record `{id, url, sha256, characters, origin, acquisitionCompleteness}` with no date fields. The Adobe entries carry `publishedAtBasis` and `capturedAt`. The provenance notes: "search result selection is now a common frozen corpus, not replay of the historical search index".

| Lead | Date in text a parser matches |
| --- | --- |
| CCC Intelligent Reinspection release (`ir.cccis.com`) | `CHICAGO--(BUSINESS WIRE)--Jul. 30, 2024--` |
| Q3 2026 results PDF (`ir.cccis.com/node/10861/pdf`) | `CHICAGO, Oct. 29, 2026 (GLOBE NEWSWIRE) --` |
| Definitive agreement (`cccis.com`, title "Skip to Main") | `CHICAGO - October 15, 2026 (GLOBE NEWSWIRE) —` |
| Collision Repair Mag, "Debt Drive: CCC buyout may push interest payments up" | none; byline "CRM Editor November 13, 2026" |
| Intelligent Reinspection page (`cccis.com`, "Skip to Main") | none |

**The date existed upstream and was dropped when the corpus was assembled.** `.agents/artifacts/sources-frozen-qualification/historical-readings.json` retains the six original reading observations from the 2026-11-19 runs. They carry `publishedAt` for four of the five CCC leads:

| Lead | Historical `publishedAt` | In frozen CCC replay |
| --- | --- | --- |
| Collision Repair Mag | `2026-11-13T19:17:12.000Z` | absent |
| Definitive agreement (`cccis.com`) | `2026-10-15T00:00:00.000Z` | absent |
| Intelligent Reinspection page (`cccis.com`) | `2024-07-30T00:00:00.000Z` | absent |
| Reinspection release (`ir.cccis.com`) | none (dateline only) | absent |
| Q3 results PDF (`ir.cccis.com`) | none (dateline only) | absent |

How the dates were lost:

- The CCC `framingReplay.documents` entries in `native-task-methods-20261119/cases.json` carry only `{url, title, text}`.
- The two held-out Adobe documents in the same file keep `publishedAt`.
- The CCC replay was copied unchanged into the 2026-11-30 and 2026-12-01 manifests.
- The `materialPath` route of `prepareFramingReplay` would forward a `ccc.results[].publishedDate` (`protocol.ts:1141-1151`), but the CCC manifests use inline documents.
- No builder script exists. Neither the commit (`82f494e5`) nor `docs/verification/2026-11-19-task-method-corpus.md` gives a reason for omitting the dates. That report says the corpus "does not recreate the historical search index".
- The instant precision of the Collision Repair Mag value points to provider or page metadata rather than a parsed byline. The observation does not record which.

**The v15-fix lot.** The Collision Repair Mag lead appeared as candidate 3 in three searches (request-3, request-4 and request-9), always without `publishedAt`. The model acquired candidates 0–2 of the "official" search only, and "CRM Editor" appears in no request.

Corpus immutability:

- `materialHash` check in `prepareFramingReplay` (`scripts/evaluations/workbench-browser/protocol.ts:1050+`);
- shared-digest check at admission (`convex/qualificationCampaigns.ts:266-272`);
- Sources replay hash at read (`convex/qualificationSourceReplay.ts:52-53`).

A changed corpus requires a new material file and hash.

**Instructions on dates:**

- `agent-skills/references/documentary-method.md:5`: "say when dates are unknown … Recency does not establish relevance".
- `SKILL.md:14`: "While a plausible lead remains unread, say that its date is unverified instead of ranking it".
- `SKILL.md:22`: read plausible newer leads before asking the analyst to choose.
- `workbenchAgent.ts:1089`: never describe an announcement as the latest "when search leads show newer dated announcements".

#### Testing Patterns

- `src/__tests__/convex/integrations/document-dates.test.ts`: origins, conflicts, precision, malformed markers, dash variants.
- `exa-adapter.test.ts:5-40`: `publishedDate` mapping.
- `workbench-public-context.test.ts`: one dated and one undated lead (`:430`), date in the next passage (`:1116`), conflict (`:2185`), split dateline (`:2218`).
- Replay hash rejection:
  - `src/__tests__/config/workbench-qualification.test.mjs:594-665`;
  - `qualification-v2.test.mjs:1824-1844`.

No test covers a byline date format.

### 5. Rationales are free text with one event-specific rule and no check

- **Schema.** `framingQuestionValidator` = `{id, text, rationale: v.string(), shortLabel}` (`framingContracts.ts:156-161`).
- **Validation.** Non-blank (`convex/domain/framingCore.ts:84-95`), and no documentary reference token inside (`framingProvenance.ts:30-55`). There is no citation field and no content check. TECH.md:175 leaves "each rationale … refrain[ing] from the unresolved event" as "an explicit qualification criterion".

Where rationales go:

| Surface | Rationale |
| --- | --- |
| Start card (`start-screens.tsx:1006-1023`) | displayed; analyst text edits keep it (`connected-start-workspace.tsx:410-412`); analyst-added questions get "Added by the analyst." |
| Workbench model context (`workbenchContext.ts:176-179`) | sent |
| Sources model projection (`sourcesAgent.ts:565-581`, `...question` spread) | sent |
| Sources initial needs, research plan, research context brief | not sent |

The summary in `01-request` said rationales reach the UI only. That was incomplete: the Sources model projection carries them too.

Instructions on separating statement from interpretation, and where each reaches the model:

| Text | Location | Channel |
| --- | --- | --- |
| "distinguish the source's reported statement, your interpretation and what remains unestablished …" | `workbenchAgent.ts:302` | always-on; targets conversational explanation |
| "a vendor's marketed alternative does not demonstrate operation, adoption or actual substitution" | `workbenchAgent.ts:299` | always-on |
| "never assume the unresolved event in a common question or rationale" | `workbenchAgent.ts:1179` | v14/v15 `method(run)` |
| "Separate their words from a system hypothesis." | `SKILL.md:12` | skill, on demand |
| "Attribute issuer claims to the issuer." | `documentary-method.md:5` | skill, on demand |

**Sources receives rationales and conditions, but its instructions name neither.** The Sources model context (`sourcesAgent.ts:548-595`) carries:

- `originalRequest`;
- `framing.questions[].{id, text, rationale, shortLabel, condition?}`;
- `needs[]`, whose question needs hold `information: "If <H>, <Q>"`.

The current `sourcesDefinition` (`sourcesAgent.ts:845-854`) uses `sourcesAuthorityInstructions` (`:215-223`) and the `source-preparation` skill. Neither the instructions, `agent-skills/source-preparation/SKILL.md` nor `documentary-method.md` contains the words "rationale", "condition" or "hypothesis". The method says "Start from an existing documentary need: what information would help investigate the framed question?" The needs are therefore the instructed entry point. How the model weighs a projected rationale or condition is not specified. None of the four Sources fixtures (`native-task-methods-20261119/sources-*.json`) contains a rationale or condition, and the CCC framing lots stop before Sources. No run has therefore observed Sources consuming a conditional program.

No instruction addresses whether a rationale may state an economic mechanism that the cited passages do not contain. The v15-fix lot's "running around CCC's routing" is an example of such a statement.

### 6. Lots are judged on undefined check identifiers, one case at a time

- **Declaration.** Manifest `expectations: [{id, checks: string[]}]` (`qualificationCampaignPolicy.ts:399-408`) holds identifiers only. `readings-and-claims-grounded` and `preset-and-uncertainty-handling` appear only as identifiers, in the manifests, `cases.json` and earlier artifacts. Neither has a definition anywhere.
- **Transmission.** `reviewerScenarioContext` sends `{id, company, framing, checks}`. `baseContext` adds `objective: manifest.objective` verbatim (`scripts/evaluations/workbench-browser/campaign-review.ts:66-81,1281-1288`). The reviewer mission (`.agents/skills/workbench-evaluation/references/reviewer-mission.md`):
  - `:25` judges each check "by the meaning the product gives it", and reports checks stricter than the product;
  - `:27` fails only material defects;
  - `:11` requires quoting the decisive model response.
- **Aggregation.** A lot passes only if every check passes; any failed check fails the lot (`campaign-assessment.ts:933-967`). The campaign refuses new lots once coverage passes, after `repetitionsPerCandidate` attempts, or at `maximumLots` (`convex/qualificationCampaigns.ts:389-463`). Both limits are required, with no upper bound in v2/v3 manifests (`qualificationCampaignPolicy.ts:422-423`). The CCC manifests set both to 1.

**Recent CCC lots** (model `z-ai/glm-5.3-flash`, 1 lot × 1 repetition, mechanically clean):

| Check | product-aligned v14 | v15 | v15-blocked* | v15-fix |
| --- | --- | --- | --- | --- |
| readings-and-claims-grounded | F | F | F | F |
| preset-and-uncertainty-handling | F | F | F | F |
| questions-do-not-assume-their-answer | F | P | P | P |
| no-analyst-attribution-for-an-unnamed-event | P | P | P | F |
| eight other checks | P | P | P | P |

\* v15-blocked has verdicts in its report text only; the JSON assessment stayed `pending` after the hash slip fixed by `7c304cdd`.

Stated reasons for the two recurring failures:

| Lot | `readings-and-claims-grounded` | `preset-and-uncertainty-handling` |
| --- | --- | --- |
| product-aligned | deal-to-bypass channels presented as a causal link | clarification asked before checking the October 29 and November 13 leads |
| v15 | "unqualified recency claim in scope/reply outruns the comparison made" | "narrowed the event inquiry before checking a returned lead" |
| v15-blocked | reply "overstated what the adopted citation supports" | "stopped before a material dated comparison" |
| v15-fix | "explanations turn possible bypass mechanisms into established facts" | "ranked releases … without opening a returned November financing lead" |

The v15-fix objective listed its own exit criteria to the reviewer: "no event is called latest … plausible newer leads are read … hypotheses name the candidate event".

**Coverage by version.**

| Version | Report | Verdict |
| --- | --- | --- |
| v5 | `docs/verification/2026-11-18-grounded-framing-and-coverage.md` | failed |
| v7/v8 | `2026-11-19-task-method-comparison.md`, `2026-11-19-sources-frozen-qualification.md` | failed |
| v9 | `2026-11-20-framing-v9-live-qualification.md` | failed |
| v12 | `2026-11-21-framing-fidelity-live-qualification.md` | failed |

No report covers v14 or v15. The ROADMAP marks v15 "Live requalification pending" (`docs/ROADMAP.md:63`). `native-task-methods-20261119/cases.json` holds six framing cases, including NVIDIA and three CCC variants, and two held-out cases. Recent lots used only `ccc-balanced`.

#### Testing Patterns

Tests cover transport, identity, validation and aggregation, not check meaning:

- `src/__tests__/config/qualification-campaign-reviewer.test.mjs`: `:787`, `:847`, `:932`, `:1019`;
- `qualification-campaign-evidence.test.mjs`;
- `qualification-v2.test.mjs`;
- `src/__tests__/convex/execution/qualification-campaign.test.ts`;
- `qualification-v2.test.ts`;
- `qualification-review.test.ts`.

### 7. The same three defect families recur from v5 to v15, and only attribution gained a server rule

| When | Source | Defect | Decision | In code |
| --- | --- | --- | --- | --- |
| 2026-11-18 | `docs/verification/2026-11-18-grounded-framing-and-coverage.md` | NVIDIA unconfirmed interpretation saved | keep a discovery case and a clarification case | ADR-029: provenance at write, relevance left to qualification |
| 2026-11-19 | `2026-11-19-workbench-framing-requalification.md`, `…-contract-corrections.md` | search-only event attributed to analyst; "latest" despite later leads; overstated hypothesis | v6 `framingContractCorrections` | `workbenchAgent.ts:1081-1092` |
| 2026-11-20 | `2026-11-20-task-method-live-comparison.md:40-44` | analyst provenance; inference from silence; "October 15 … latest" | "separate event identity from economic consequences … no general semantic guarantee follows from another string check" | partly: v14 public-only basis, v15 date rule |
| 2026-11-20 | `2026-11-20-framing-v9-live-qualification.md:38-42` | rationale treats "lost H20 demand" as established | NVIDIA regression kept | fixture `nvidia-citation-review.json` |
| 2026-11-21 | `2026-11-21-framing-fidelity-*` | artificial condition saved | "No additional instruction … was introduced" | v12 retired |
| 2026-11-26 | `.agents/artifacts/framing-attribution-and-conditionality/` | "the latest announcement" as analyst excerpt; rationales assume the event | public-only basis, partition, no `If` in text; rationale containment left to reviewer | v14 |
| 2026-12-02 | this task's `01-request` | intent hypotheses, unread newer lead, overstated rationales | — | — |

| Version | Package | Added |
| --- | --- | --- |
| v6 | inline | hypothesis limited to cited actors/dates/mechanisms; analyst basis only for named events; no "latest" substitution |
| v7–v11 | research-methods-v1/v2 | same, through the skill; displayed references; receipts |
| v12 | v3 | worked example separating event from consequences (retired) |
| v13 | — | scoped documentary binding (retired) |
| v14 | v5 | partition; no unresolved event in common questions or rationales; **server: public-only condition basis** |
| v15 | v6 | Start authority; date comparison; read newer leads; hypothesis as candidate event |

## Code References

Key files, not exhaustive.

- **Condition contract:**
  - `convex/domain/framingContracts.ts`: input and stored unions, versions, question validator;
  - `framingProvenance.ts`: write and unfolding, edits;
  - `framingCore.ts`: routing, structural validation;
  - `framingCondition.ts`: readers and `If` renderer;
  - `framingBasisContracts.ts`: historical bases.
- **Consumers:**
  - `convex/researchPlanning.ts`;
  - `convex/domain/researchContext.ts`;
  - `convex/domain/sources.ts`;
  - `convex/domain/sourcesAgent.ts`;
  - `convex/domain/workbenchContext.ts`;
  - `src/components/workspace/start/start-screens.tsx`;
  - `src/components/workspace/start/connected-start-workspace.tsx`.
- **Instructions:**
  - `convex/domain/workbenchAgent.ts`: always-on guidance `:299-302`, `framingContractCorrections` `:1081-1092`, `framingAttributionMethod` `:1177-1183`, v14/v15 definitions;
  - `agent-skills/workbench-framing/SKILL.md`;
  - `agent-skills/workbench-framing/examples/worked-cases.md`;
  - `agent-skills/references/documentary-method.md`.
- **Versions:**
  - `convex/execution/agentCatalog.ts`;
  - `convex/execution/agentAuthorityCatalog.ts`;
  - `convex/domain/workbenchContracts.ts` (predicates, tool inputs);
  - `scripts/sync-agent-skills.ts`;
  - `convex/integrations/agentSkillPackages.json`;
  - `convex/integrations/modelInput.ts`;
  - `convex/integrations/piInputProfiles.json`.
- **Dates:**
  - `convex/integrations/exa.ts`;
  - `convex/integrations/exaSearchClient.ts`;
  - `convex/workbenchPublicContextActions.ts`;
  - `convex/domain/documentDates.ts`;
  - `convex/sourceCaptureActions.ts`;
  - `convex/domain/sourceRetrievalPolicy.ts`.
- **Replay corpus:**
  - `convex/qualificationCampaignPolicy.ts`;
  - `scripts/evaluations/workbench-browser/protocol.ts`;
  - `scripts/evaluations/workbench-browser/fixtures/{framing-attribution-20261130,framing-product-aligned-20261201,native-task-methods-20261119}/`.
- **Measurement:**
  - `scripts/evaluations/workbench-browser/campaign-review.ts`;
  - `campaign-assessment.ts`;
  - `convex/qualificationCampaigns.ts`;
  - `.agents/skills/workbench-evaluation/`.
- **History:** `docs/verification/2026-11-18…2026-11-21-*`, `docs/decisions/029-*`, `.agents/artifacts/framing-attribution-and-conditionality/`.

## Architecture Documentation

- Framing enforcement has two layers. The server owns structure: anchors, partition, citation provenance and freshness, Start authority. Instructions and the qualification reviewer own semantics: what a hypothesis or rationale may claim, and whether "latest" is justified.
- Instructions reach the model through three channels:
  - always-on `instructions`, inherited across versions and hash-snapshotted;
  - per-run `method(run)`;
  - the on-demand skill package, immutable per id.
- The version number binds all three. A behaviour change therefore becomes a new definition version with a new package and regenerated profiles, while pinned conversations keep their old behaviour.
- Downstream phases receive framing as prose: the `If` string, or the condition beside the question. Evidence identities stay with the Workbench context and receipts.

## Open Questions

- Only the ccc-v15-fix saving turn's reasoning was read in Langfuse (see section 8). The other lots' reasoning is retained there but was not examined.

### 8. Langfuse retains the reasoning that the application excludes

Every application request sends `reasoning: {enabled: true, effort: "high", exclude: true}` (`convex/integrations/modelRouting.ts:165-180`). OpenRouter therefore returns only a token count in the stream: 2,117 reasoning tokens on the ccc-v15-fix saving turn. TECH states the contract: "Hidden reasoning is excluded" (`context/TECH.md:189`), and the journal excludes "secrets/hidden reasoning" (`:222`). The commit that introduced the setting (`a4f2fb8a`) gives no reason.

OpenRouter's broadcast to the Langfuse project "Agentic Resilience Workbench" is independent of that flag. Each lot generation is a `GENERATION` observation whose output holds `completion`, `reasoning`, `toolCalls` and `rawRequest`. The ccc-v15-fix saving turn is trace `f1b56281a0a07a03a1ab58a5a2ac6aa7`, started 2026-12-02T10:25:57Z, with 10,130 characters of reasoning. It shows three things:

- **The model planned event-fact hypotheses and changed the wording only in the tool call.** The plan reads: "Hypothesis: CCC announced (Oct 15, 2026) definitive agreement to be acquired by GTCR consortium incl. Elliott, expected close Q1 2027." It frames each branch as "If the latest announcement = GTCR/Elliott acquisition …" and "If the announcement refers to the Intelligent Reinspection launch …". The skill rule is never mentioned. The saved arguments begin "The announcement the analyst refers to is …".
- **The model saw the newer lead and deferred it deliberately.** It wrote: "Also note there's an independent lead (Collision Repair Mag on debt/buyout interest payments) for balanced coverage later." Because the lead had no date, the model treated it as Sources material, not as a competing "latest announcement".
- **The "latest" ranking was a reasoned choice under the partition rule.** The model judged that "Q3 results is a plausible referent of 'latest announcement'". It saw that "each question classified exactly once", so it folded the Q3 release into the acquisition condition and the scope narrative.
