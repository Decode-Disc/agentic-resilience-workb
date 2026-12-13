---
date: 2026-11-28T14:26:00+01:00
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "067d15d69f3da0b56f98f070377a2a5993747e78"
topic: "Operation-Targeted Mid-Workflow Qualification"
type: research
tags: [research, qualification, convex, pi-durable, operations, replay, fixtures]
status: complete
flow: tdd
---

# Research: Operation-Targeted Mid-Workflow Qualification

## Research Question

1. In `convex/qualificationInitialFixtures.ts`, `convex/qualificationInitialFixtureSetup.ts`, `convex/qualificationCampaignPolicy.ts` (`sourcesReplaySchema`), `convex/e2eFixtures.ts` (`seedRecordedSourceReview`), and `src/__tests__/convex/execution/sources-frozen-replay.test.ts`, what mid-workflow seeding and frozen-replay mechanisms already exist, which database tables and states do they populate, and what constraints or guards (`E2E_FIXTURES_ENABLED`, hash pinning, local-only checks) govern them?
2. Across `convex/execution/operations.ts`, `convex/execution/invocationLifecycle.ts`, and `convex/integrations/piMission.ts`, how is a business operation represented across its lifecycle (`enqueue`/`enqueueNative` -> `claim` -> `executeLocal` or `dispatch`/`beginScheduledExecution` -> `recordResult` -> observation adoption), and what exact state links an operation to its parent mission, run, corpus revision, execution generation, and Pi commit log?
3. In `convex/execution/piStore.ts`, `convex/integrations/piStorage.ts`, and `convex/execution/context.ts`, what tables and records constitute the complete durable state of an in-flight mission at a turn or operation boundary (Pi commits, storage blobs, control inputs, observations, source records, captures, passages, qualifications, framing revisions, budget/provider call receipts), and how does `openMissionPiStorage` reconstruct live execution state from them?
4. In `convex/execution/invocationLifecycle.ts`, `convex/execution/piControl.ts`, and `convex/integrations/piMission.ts`, what invariants couple a mission's persisted Pi log and prepared hashes (`preparedInputHash`, `preparedToolSetKey`, `preparedInstructionsHash`, `preparedObservationSequence`, workflow version, schema version) to the active model configuration, prompt/instructions, and generation authority?
5. In `convex/execution/fixtures.ts`, `convex/qualificationCampaigns.ts`, and `convex/execution/researchControl.ts`, how are qualification runs authorized, bound to a visitor execution slot, assigned a budget envelope, and fenced by `executionGeneration`, and how does a scenario enter live execution in `scripts/evaluations/workbench-browser/scenarios.ts` and `campaign.ts`?
6. In `scripts/evaluations/workbench-browser/protocol.ts`, `campaign.ts`, `campaign-review.ts`, and `convex/qualificationCampaignPolicy.ts`, how are scenario entry modes, frozen inputs, provenance hashes, and exported lot artifacts represented and verified today, and how does `campaign-review.ts` classify what a scenario proves (end-to-end vs frozen/partial replay)?
7. What deterministic and local test suites (`src/__tests__/convex/execution/qualification-initial-fixtures.test.ts`, `qualification-campaign.test.ts`, `sources-frozen-replay.test.ts`, `pi-mission.test.ts`) exercise mission seeding, replay, and campaign boundaries today, and what artifacts does a completed real qualification lot already export on disk?

## Research Methodology

This document describes the current system using facts from source code, Convex schema validators, test files (read, not executed in this pass), and the exported artifacts of a completed qualification lot (`/home/abdwhb/.cache/workbench-evaluations/ccc-40a65cc1-requalification-20261127/examiner/lots/lot-1/`). Open questions identify behavior that was not traced in full.

## Summary

The codebase already has four distinct seeding and replay mechanisms, none of which provides a general mid-workflow operation-targeting entry point: `framingReplay` freezes pre-start framing documents, `sourcesReplay` freezes discovery and document acquisition while keeping live agent turns and documentary control real, `initialFixture` seeds three hardcoded `example.org` synthetic States (`sources_correction`, `sources_completed_partial`, `sources_interrupted_partial`), and `seedRecordedSourceReview` reconstructs recorded qualifications for local E2E review UI tests.

Every business operation across Workbench and Sources shares one durable lifecycle in `agentOperationRequests`, linked to `researchRuns`, `agentMissions`, `agentInvocations`, `executionGeneration`, and a fenced `piSessions` lease. However, complete in-flight mission state is split across two layers: the Pi durable commit log (`piSessions`, `piCommits`, `retainedTexts`) replayed by `openMissionPiStorage`, and the Convex domain/execution tables (`researchRuns`, `framingRevisions`, `sourceSelectionProposalRebuilds`, `sources`, `sourceCaptures` + storage blobs, `aiTaskResults`, `agentOperationRequests`, `agentInvocations`, `agentExecutionEvents`).

Live `invocations.begin` enforces strict fences on `preparedInputHash`, `preparedToolSetKey`, `preparedInstructionsHash`, `preparedSerializer`, `preparedObservationSequence`, and `executionGeneration`, while `pinMissionModel` pins `mission.modelRevisionId` once per mission. Completed qualification lots already export nearly all Convex domain/execution records and raw captured text (`capture-<id>.txt`, `captures-1.json`, `sources-1.json`, `missions-1.json`, `invocations-*.json`, `requests-*.json`, `tasks-1.json`, `snapshot.json`), but do not export `piCommits` payloads.

## Detailed Findings

### 1. Four existing seeding and replay mechanisms cover narrow boundaries, not general operation targeting

| Mechanism | Primary Owner | What It Freezes / Seeds | Live Execution After Seed | Authorization & Integrity Guards |
| --- | --- | --- | --- | --- |
| `framingReplay` | `convex/qualificationCampaignPolicy.ts:259-279` | Pre-start framing documents (`documents` or `documentsRef`) | Live framing conversation and subsequent steps | `materialHash` SHA-256 verification on canonical JSON (`framingReplayDocumentsContent`) |
| `sourcesReplay` | `convex/qualificationSourceReplay.ts:19-76` | Discovery candidates (`sourceDiscovery.ts:151`, `discoverForNeed.ts:87`) and capture acquisition (`sourceCaptures.ts:920`) | Full live Sources mission (`read`, submission, `source_documentary_control`, completion) | `localBrowserFixturesEnabled()`, `run.purpose === "browser_test"`, active non-expired `browserTestContext`, `requireCampaignLot`, `requireBrowserTestRunOwner`, SHA-256 `materialHash` (`sources_replay_hash_mismatch`), mutually exclusive with `initialFixture` (`qualificationCampaignPolicy.ts:453-454`) |
| `initialFixture` | `convex/qualificationInitialFixtures.ts:1-25`, `convex/qualificationInitialFixtureSetup.ts:67-545` | Framing rev 1, `sourceSelectionProposalRebuilds`, 1 synthetic `example.org` source/capture (lexically indexed, `allowProviderCalls: false`), 1 adopted read, 2 showcase `aiTaskResults` (`documentary_control` + `documentary_qualification`) | Only `sources_correction` resumes live (`activate` -> `missions.resume`); the other two settle immediately via simulated `invocations.begin`/`finish` | `requireLocalFixtureRun`, active campaign lot (`capability === "sources"`), scenario binding match, SHA-256 hash match against `initialFixtureContent(id)`, visitor `researchSlotBlock`, `sourcesQualificationEnvelope` |
| `seedRecordedSourceReview` | `convex/e2eFixtures.ts:2144-2185` | Recorded source metadata, text, `contentHash`, `originalInputHash`, `asOfTime`, `originalResearchAngle`, and `responseJson` for E2E review UI | None (static recorded review fixture) | `env.E2E_FIXTURES_ENABLED === "true"` and `CONVEX_CLOUD_URL` host in `localhost`/`127.0.0.1`; bounded to 1–8 sources |

`qualificationInitialFixtureSetup.install` (`convex/qualificationInitialFixtureSetup.ts:353-437`) already demonstrates seeding through production owners rather than raw DB writes: it uploads text to `ctx.storage`, finalizes via `sourceCaptures.attachStorage` and `sourceCaptures.finalize`, indexes via `sourceRetrievalActions.indexCapture` (`mode: "lexical"`, `allowProviderCalls: false`), enqueues a real read operation (`operations.enqueue`), and dispatches it under `withFixturePiWriter` (`convex/execution/fixturePiWriter.ts:7-25`), which claims and cleanly closes a `piSessions` lease.

#### Testing Patterns

- `src/__tests__/convex/execution/sources-frozen-replay.test.ts` (read): 3 tests proving a frozen `sourcesReplay` corpus reaches genuine Start without becoming an illustrative fixture (line 221), revoked replay cannot finalize an upload (line 344), and a tampered `materialHash` fails closed before discovery without network fallback (line 418).
- `src/__tests__/convex/execution/qualification-initial-fixtures.test.ts` (read): 5 tests covering coverage presets (line 278), refusal of cancellation after adopted documentary read (line 349), dated fresh framing (lines 821, 865), and paired Sources fixtures (line 1146).

### 2. Every business operation executes through one durable `agentOperationRequests` contract

All mission and native operations share the `agentOperationRequests` table (`convex/execution/tableValidators.ts:476-536`). Each record links the operation to its execution context via `runId`, `missionId`, `invocationId`, `childMissionId`, `expectedGeneration`, `adoptionGeneration`, `logicalKey`, `operationVersion`, `input`, `pin`, `effect`, `expectedCaptureId`, `expectedContentHash`, `scheduledExecution`, `status`, `outcome`, `adoptedAt`, and `admissionEventId`.

```text
operations.enqueue (mission-scoped, line 639) / enqueueNative (run-scoped, line 661)
  └─ persistOperationRequest -> inserts agentOperationRequests (status: "pending") + admissionEventId
       ├─ Local DB operation -> operations.executeLocal (internalMutation, line 1949)
       │    └─ claim + local DB read/write + validate + recordResult (status: "completed")
       └─ External / async operation -> operations.dispatch (internalAction, line 1673)
            └─ claim (line 937) -> beginScheduledExecution (line 1210, status: "waiting")
                 └─ scheduled action runs -> operations.recordResult (line 1668, status: "completed")
                      └─ piMission settles & adopts observation into Pi log
```

`enqueue` (`convex/execution/operations.ts:639-660`) enforces `requireMissionAuthority(ctx, missionId, expectedGeneration)`, while `enqueueNative` (`operations.ts:661-688`) checks `requireRunAuthority` or `requireDossierAuthority` and verifies `run.executionGeneration === expectedGeneration`.

#### Testing Patterns

- `src/__tests__/convex/execution/dispatch.test.ts` and `operation-conformance.test.ts` (referenced in repo, not read in this pass) cover operation dispatch and conformance.

### 3. In-flight mission state is split between the Pi commit log and Convex domain tables

`openMissionPiStorage` (`convex/integrations/piStorage.ts:40-170`) claims a fenced `piSessions` lease via `piStore.claim`, paginates `piCommits` via `piStore.scan`, hydrates any payload exceeding `PI_COMMIT_MAX_BYTES` from `retainedTexts`/`retainedTextFragments` with `verifyRetainedText`, and replays each `StorageWrite[]` sequentially into an in-memory `PiConvexStorage` projection (`piStorage.ts:195-228`). It rejects sequence gaps (`pi_log_sequence_conflict`) and enforces `PI_SESSION_MAX_BYTES`.

A seeded mission does not require prior `piCommits` to start live execution: in `qualificationInitialFixtureSetup.install`, `withFixturePiWriter` claims and closes a `piSessions` lease only to authorize `operations.dispatch` without writing Pi conversation turns, and when `sources_correction` calls `missions.resume`, `piMission.ts:197-206` opens an empty `PiConvexStorage` and builds the agent's initial view from Convex state via `buildMissionContext`.

The Pi commit log alone does not hold business state. Reconstructing a live mid-workflow mission requires consistent records across both layers:

| Layer | Tables (`convex/schema.ts`, `convex/execution/tableValidators.ts`, `piStorageValidators.ts`) | Role at Operation Boundary |
| --- | --- | --- |
| **Pi durable log** | `piSessions`, `piCommits`, `retainedTexts`, `retainedTextFragments` | Session lease (`epoch`, `generation`, `sequence`, `nextId`, `observationSequence`, `settledSequence`), serialized Pi state writes, large text fragments |
| **Mission & invocation control** | `agentMissions`, `agentInvocations`, `agentInvocationPayloads`, `agentOperationRequests`, `agentExecutionEvents`, `providerCalls` | Mission status/scope/model pin, invocation history and prepared hashes, operation requests/effects, audit events, billing receipts |
| **Conversation (Workbench)** | `agentConversations`, `agentConversationTurns`, `agentMessageDeliveries` | Queued/processed analyst messages, control commands, publication revisions |
| **Run & domain corpus** | `researchRuns`, `framingRevisions`, `corpusRevisions`, `sourceSelectionProposalRebuilds` (`sourcesMission`), `sources`, `sourceCaptures` (+ `_storage` blobs), `sourceSearchPassages`, `sourcePassages`, `aiTaskResults` | Active framing, preparation state (`needs`, `captureIds`, `qualifications`), captured document blobs and lexical index, documentary control/qualification outputs |

#### Testing Patterns

- `src/__tests__/convex/execution/pi-mission.test.ts` and `pi-deferred-wake.test.ts` (referenced in repo, not read in this pass) exercise Pi storage replay and deferred wake semantics against `convex-test`.

### 4. `invocations.begin` and `pinMissionModel` enforce strict hash, generation, and model-routing fences

Before any model call, `invocations.begin` (`convex/execution/invocationLifecycle.ts:518-768`) enforces five invariants:

1. **Authority and session fencing:** calls `requireMissionAuthority` and `requirePiDispatchLease`, verifies `piSession.missionId === mission._id && piSession.generation === expectedGeneration` (`pi_writer_fenced`, lines 571-578), and rejects mismatched `mission.provenance` (`invocation_identity_conflict`, lines 567-568).
2. **Idempotent task key:** keys invocations by `${piSessionId ?? mission._id}:${taskKey}` (line 579) on `agentInvocations.by_run_and_task_key`.
3. **Boundary readiness:** returns `blocked` if `pauseResearchAtBoundary` triggers (`research_paused`), if non-compaction `hasOutstandingOperations` is true (`pending_operations`), or if `lastInvocationId` is still `"started"` (`invocation_pending`) (lines 618-626).
4. **Prepared input and tool/instruction drift check:** recomputes `buildMissionContext`, `sha256Hex(context.inputJson)`, `agentToolSetKey(agentToolSchemas(...))`, `sha256Hex(piInstructionSection(preparedDefinition.instructions))`, `NATIVE_MODEL_SERIALIZER`, and `snapshot.nativeObservations?.throughSequence`. Any mismatch returns `{ kind: "blocked", code: "native_input_changed" }` (lines 646-679).
5. **Immutable model pinning:** on live execution (`args.provenance === "live"` in `invocations.begin:627` or `!args.simulation` in `missions.resume:390`), `pinMissionModel` (`convex/execution/modelConfigurationCore.ts:87-120`) pins `mission.modelRevisionId` once if unset. Because a fresh mission has no `modelRevisionId` yet, a newly created mission picks up the active campaign model configuration on its first live turn, whereas an existing mission keeps its original `modelRevisionId`.

#### Testing Patterns

- `invocations.begin` fencing and `native_input_changed` behavior are exercised in `src/__tests__/convex/execution/pi-mission.test.ts` (not read in this pass).

### 5. Qualification runs bind authorization, visitor slot exclusivity, and campaign budgets before entering execution

In `scripts/evaluations/workbench-browser/scenarios.ts`, each scenario is prepared via `e2eFixtures.seedSourceReviewScenario` -> `fixtures.bindCampaignScenarios` -> `fixtures.authorizeWorkbenchQualification` (`convex/execution/fixtures.ts:208, 1082`). Campaign manifests (`convex/qualificationCampaignPolicy.ts:387-426`) support both `executionSurface: "browser"` and `executionSurface: "backend"` (`scenarios.ts:391-392`), per-scenario `limits`, `sourcesEnvelope`, `framingReplay`, `sourcesReplay`, and `initialFixture`.

At scenario execution start (`scenarios.ts:751-791`), the runner branches into two paths:
- If `scenario.initialFixture` is set, it runs `qualificationInitialFixtureSetup.install` and, for `sources_correction`, `qualificationInitialFixtureSetup.activate` (which calls `missions.resume`).
- Otherwise, it calls `fixtures.activateWorkbench` and executes the scenario's declared `steps` (`save_framing`, `send_message`, `start_research`, `wait_for`, etc.).

Visitor execution slot exclusivity (`researchSlotBlock` in `qualificationInitialFixtureSetup.ts:116`), `executionGeneration` fencing, and campaign/lot budget reservations (`convex/qualificationCampaigns.ts`) remain active for both paths.

#### Testing Patterns

- `src/__tests__/convex/execution/qualification-campaign.test.ts` (read): 17+ tests covering lot admission idempotency, concurrent lot refusal, campaign closure revocation, route pricing pinning, reservation accounting, and cleanup fencing before context teardown.

### 6. Campaign exports preserve almost all domain and execution records on disk, except `piCommits`

`scenarios.ts:737-772` records explicit provenance metadata per scenario: `retrieval-mode.json` (`mode: "frozen_replay"` with `materialHash` vs `mode: "live_discovery"`) and `initial-fixture.json` (`provenance: "retained_illustrative_material_not_live_evidence"`). `campaign-review.ts:1260-1437` feeds `campaign-lot.json` (containing the full manifest, `executionSurface`, and expectations) and `evidence-index.json` (canonical relative paths and hashes) into the automated reviewer so the review assesses frozen evidence without modifying it.

Inspection of the completed CCC examiner lot (`/home/abdwhb/.cache/workbench-evaluations/ccc-40a65cc1-requalification-20261127/examiner/lots/lot-1/evidence-index.json`) shows 297 exported non-code files across `before-cleanup-*` and `after-cleanup-*` observation directories:
- **Exported today:** verbatim Convex paginated documents (`{ page, isDone, continueCursor }`) for `captures-1.json` (`captureKey`, `corpusRevisionId`, `normalizerVersion`, `requestedUrl`, `sourceId`, `status`), `requests-1.json` (`input`, `outcome`, `pin`, `status`, `logicalKey`, `operationVersion`, `scheduledExecution`, `adoptedAt`), `tasks-1.json` (`taskType`, `schemaVersion`, `inputHash`, `output`, `executionMode`), `sources-1.json`, `missions-1.json`, `invocations-1..N.json`, `receipts-1..N.json`, and `messages-1.json`, alongside raw `capture-<id>.txt` text blobs and `snapshot.json` (containing full `framing`, `preparation`, `sourcesMission`, `run`, `mission`, `conversation`, and `accounting`).
- **Not exported today:** `piCommits` payloads and `retainedTexts` for Pi commits. `convex/execution/fixtures.ts:1730-2085` queries `piSessions` only for session IDs and summary metadata, not raw `piCommits`.

#### Testing Patterns

- `src/__tests__/config/workbench-protocol.test.mjs` (referenced in repo, not read in this pass) tests protocol fingerprinting and manifest validation.

## Code References

Key files covered (focused on operation lifecycle, seeding/replay, Pi storage, and qualification runner; not exhaustive across UI):

- **Seeding and replay owners:**
  - `convex/qualificationInitialFixtures.ts` — hardcoded illustrative fixture IDs and content hash owner
  - `convex/qualificationInitialFixtureSetup.ts` — `seed`, `retain`, `install`, `settle`, `activate`, `finish`
  - `convex/qualificationSourceReplay.ts` — `readSourcesReplay`, `sourcesReplayCandidates`
  - `convex/execution/fixturePiWriter.ts` — `withFixturePiWriter` lease helper for fixture setup
  - `convex/e2eFixtures.ts` — `seedSourceReviewScenario`, `seedRecordedSourceReview`
- **Durable execution and Pi storage:**
  - `convex/execution/operations.ts` — `enqueue`, `enqueueNative`, `claim`, `beginScheduledExecution`, `recordResult`, `dispatch`, `executeLocal`
  - `convex/execution/invocationLifecycle.ts` — `begin` (authority, lease, prepared hashes, native input fences)
  - `convex/execution/modelConfigurationCore.ts` — `pinMissionModel`, `resolveAgentModel`
  - `convex/execution/piStore.ts` — `claim`, `append`, `stageCommit`, `publishCommit`, `scan`, `mint`, `inputSnapshot`, `pendingObservations`
  - `convex/integrations/piStorage.ts` — `openMissionPiStorage`, `PiConvexStorage`
  - `convex/execution/tableValidators.ts` & `convex/execution/piStorageValidators.ts` — execution and Pi table schemas
- **Qualification policy, runner, and review:**
  - `convex/qualificationCampaignPolicy.ts` — `campaignManifestSchema`, `qualificationScenarioSchema`, `framingReplaySchema`, `sourcesReplaySchema`
  - `convex/execution/fixtures.ts` — `bindCampaignScenarios`, `authorizeWorkbenchQualification`, `activateWorkbench`, `inspectSourcesQualification`
  - `scripts/evaluations/workbench-browser/scenarios.ts` — scenario preparation, `initialFixture` vs `activateWorkbench` branching, step execution, artifact saving
  - `scripts/evaluations/workbench-browser/campaign-review.ts` — frozen evidence ingestion and automated review

## Architecture Documentation

```mermaid
flowchart TB
    Manifest["campaign-lot.json (manifest + scenarios)"]
    Manifest -->|"framingReplay"| FR["Pre-start framing docs"]
    Manifest -->|"sourcesReplay"| SR["Frozen discovery + capture acquisition<br/>(readSourcesReplay in sourceDiscovery & sourceCaptures)"]
    Manifest -->|"initialFixture"| IF["Hardcoded synthetic example.org baseline<br/>(qualificationInitialFixtureSetup.install)"]

    subgraph MissionState["In-Flight Mission State at Operation Boundary"]
        direction LR
        Pi["Pi Durable Layer<br/>piSessions + piCommits + retainedTexts<br/>(replayed by openMissionPiStorage)"]
        Exec["Execution Layer<br/>agentMissions + agentInvocations<br/>+ agentOperationRequests + agentExecutionEvents"]
        Domain["Domain Corpus Layer<br/>researchRuns + framingRevisions<br/>+ sourceSelectionProposalRebuilds<br/>+ sources + sourceCaptures + _storage + aiTaskResults"]
    end

    IF -->|"withFixturePiWriter + operations.dispatch"| MissionState
    SR -->|"live agent turns"| MissionState
    MissionState -->|"before_cleanup / after_cleanup export"| Export["On-disk Lot Archive<br/>(exports Domain + Exec + capture-*.txt;<br/>does NOT export piCommits)"]
```

## Open Questions

1. How does the documentary examiner handler invoked by `request_documentary_check` / `submit_documentary_qualification` (`convex/domain/sourcesAgent.ts:379-414` and its scheduled action owner) read its inputs — solely from `agentOperationRequests`, `sourceCaptures`, and `framingRevisions`, or also from `agentMissions` / `sourceSelectionProposalRebuilds.sourcesMission` state?
