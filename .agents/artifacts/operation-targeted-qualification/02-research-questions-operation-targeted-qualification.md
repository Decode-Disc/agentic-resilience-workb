---
type: research-questions
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "067d15d69f3da0b56f98f070377a2a5993747e78"
flow: tdd
---

# Research Questions: Operation-Targeted Mid-Workflow Qualification

## Key Context Pointers

- Durable execution and operation lifecycle:
  - `convex/execution/operations.ts` (`enqueue`, `enqueueNative`, `claim`, `beginScheduledExecution`, `recordResult`, `dispatch`, `executeLocal`, `readScheduledInput`)
  - `convex/execution/piStore.ts` (`claim`, `append`, `stageCommit`, `publishCommit`, `mint`, `scan`, `inputSnapshot`, `pendingObservations`, `controlFrontier`)
  - `convex/execution/piControl.ts`
  - `convex/execution/invocationLifecycle.ts`
  - `convex/integrations/piMission.ts`
  - `convex/integrations/piStorage.ts`
- Existing seeding, replay, and fixture owners:
  - `convex/qualificationInitialFixtures.ts`
  - `convex/qualificationInitialFixtureSetup.ts` (`seed`, `retain`, `install`, `settle`, `activate`, `finish`)
  - `convex/qualificationCampaignPolicy.ts` (`campaignManifestSchema`, `sourcesReplaySchema`)
  - `convex/qualificationCampaigns.ts`
  - `convex/e2eFixtures.ts` (`seedRecordedSourceReview`, `seedSourceReviewScenario`)
  - `convex/execution/fixtures.ts`
  - `src/__tests__/convex/execution/sources-frozen-replay.test.ts`
- Qualification runner and review:
  - `scripts/evaluations/workbench-browser/protocol.ts`
  - `scripts/evaluations/workbench-browser/campaign.ts`
  - `scripts/evaluations/workbench-browser/scenarios.ts`
  - `scripts/evaluations/workbench-browser/campaign-review.ts`
- Reference contracts:
  - `PRODUCT.md`
  - `context/TECH.md`
  - `docs/ROADMAP.md`

## Questions

1. In `convex/qualificationInitialFixtures.ts`, `convex/qualificationInitialFixtureSetup.ts`, `convex/qualificationCampaignPolicy.ts` (`sourcesReplaySchema`), `convex/e2eFixtures.ts` (`seedRecordedSourceReview`), and `src/__tests__/convex/execution/sources-frozen-replay.test.ts`, what mid-workflow seeding and frozen-replay mechanisms already exist, which database tables and states do they populate, and what constraints or guards (`E2E_FIXTURES_ENABLED`, hash pinning, local-only checks) govern them?
2. Across `convex/execution/operations.ts`, `convex/execution/invocationLifecycle.ts`, and `convex/integrations/piMission.ts`, how is a business operation represented across its lifecycle (`enqueue`/`enqueueNative` -> `claim` -> `executeLocal` or `dispatch`/`beginScheduledExecution` -> `recordResult` -> observation adoption), and what exact state links an operation to its parent mission, run, corpus revision, execution generation, and Pi commit log?
3. In `convex/execution/piStore.ts`, `convex/integrations/piStorage.ts`, and `convex/execution/context.ts`, what tables and records constitute the complete durable state of an in-flight mission at a turn or operation boundary (Pi commits, storage blobs, control inputs, observations, source records, captures, passages, qualifications, framing revisions, budget/provider call receipts), and how does `openMissionPiStorage` reconstruct live execution state from them?
4. In `convex/execution/invocationLifecycle.ts`, `convex/execution/piControl.ts`, and `convex/integrations/piMission.ts`, what invariants couple a mission's persisted Pi log and prepared hashes (`preparedInputHash`, `preparedToolSetKey`, `preparedInstructionsHash`, `preparedObservationSequence`, workflow version, schema version) to the active model configuration, prompt/instructions, and generation authority?
5. In `convex/execution/fixtures.ts`, `convex/qualificationCampaigns.ts`, and `convex/execution/researchControl.ts`, how are qualification runs authorized, bound to a visitor execution slot, assigned a budget envelope, and fenced by `executionGeneration`, and how does a scenario enter live execution in `scripts/evaluations/workbench-browser/scenarios.ts` and `campaign.ts`?
6. In `scripts/evaluations/workbench-browser/protocol.ts`, `campaign.ts`, `campaign-review.ts`, and `convex/qualificationCampaignPolicy.ts`, how are scenario entry modes, frozen inputs, provenance hashes, and exported lot artifacts represented and verified today, and how does `campaign-review.ts` classify what a scenario proves (end-to-end vs frozen/partial replay)?
7. What deterministic and local test suites (`src/__tests__/convex/execution/qualification-initial-fixtures.test.ts`, `qualification-campaign.test.ts`, `sources-frozen-replay.test.ts`, `pi-mission.test.ts`) exercise mission seeding, replay, and campaign boundaries today, and what artifacts does a completed real qualification lot already export on disk?
