---
type: request
repos:
  - identifier: "Decode-Disc/agentic-resilience-workb"
    sha: "067d15d69f3da0b56f98f070377a2a5993747e78"
---

# Original Request: Operation-Targeted Mid-Workflow Qualification

Explore and design a general mechanism for targeting specific business operations during live qualification without replaying the entire upstream workflow from the beginning, while preserving authorization, generation fencing, evidence provenance, and explicit qualification proof boundaries.

Today, qualifying a downstream operation such as the documentary examiner (`source_documentary_control`) on real captured material requires re-running the full upstream sequence (`framing -> discovery -> acquire_document -> read -> submission -> examiner`) on every iteration. The existing mid-workflow fixture registry (`convex/qualificationInitialFixtures.ts`) only supports three hardcoded synthetic `example.org` fixtures (`sources_correction`, `sources_completed_partial`, `sources_interrupted_partial`). As additional workflows and operations are added to the Workbench, re-running full upstream paths to iterate on one operation becomes increasingly slow and expensive.

All current and future mission operations share the same durable execution contract (`operations.claim -> execution -> operations.recordResult` backed by the Convex Pi commit log and corpus state). The exploration should evaluate a general mid-workflow targeting mechanism built on that shared contract rather than bespoke per-operation fixtures.

## Exploration Scope and Open Questions

1. **Existing replay and seeding foundations:** inspect `seedRecordedSourceReview` in `convex/e2eFixtures.ts`, `convex/qualificationInitialFixtureSetup.ts`, `convex/execution/fixtures.ts`, and `src/__tests__/convex/execution/sources-frozen-replay.test.ts` to determine what capture, replay, or seeding primitives already exist and can be extended.
2. **Targeting mechanism trade-offs:** compare (a) forking a new live run from a recorded real run at an explicit operation boundary (cloning durable Pi log, corpus, and adopted operations under a fresh generation and budget), (b) direct isolated operation invocation from a frozen input payload, and (c) hand-authored per-operation fixtures — evaluating maintenance cost as new workflows are added and fidelity to real upstream outputs.
3. **Version and schema drift:** define how a recorded checkpoint or frozen capture is pinned to workflow version, schema, tool set, and corpus revision, and when a checkpoint must be invalidated instead of replayed.
4. **Pi log and model/prompt portability:** determine whether a forked mid-workflow run can safely resume with a different model or updated prompt/instructions, and what context must be preserved or re-rendered.
5. **Authority, isolation, and budget boundaries:** ensure forked or targeted runs obtain a fresh execution generation, explicit authorization, and independent budget/slot accounting without inheriting privileges from the source run.
6. **Qualification proof status and campaign review:** define how `protocol.ts`, `campaign.ts`, `scenarios.ts`, and `campaign-review.ts` declare and audit a targeted mid-workflow slice so automated and human reviews distinguish isolated operation evidence from end-to-end integration evidence.

## Source Pointers

- Durable execution and operation boundaries:
  - `convex/execution/operations.ts`
  - `convex/execution/piStore.ts`
  - `convex/execution/piControl.ts`
  - `convex/execution/invocationLifecycle.ts`
  - `convex/integrations/piMission.ts`
  - `convex/integrations/piStorage.ts`
- Existing fixture and replay owners:
  - `convex/qualificationInitialFixtures.ts`
  - `convex/qualificationInitialFixtureSetup.ts`
  - `convex/e2eFixtures.ts`
  - `convex/execution/fixtures.ts`
  - `src/__tests__/convex/execution/sources-frozen-replay.test.ts`
- Qualification campaign runner and review:
  - `scripts/evaluations/workbench-browser/protocol.ts`
  - `scripts/evaluations/workbench-browser/campaign.ts`
  - `scripts/evaluations/workbench-browser/scenarios.ts`
  - `scripts/evaluations/workbench-browser/campaign-review.ts`
- Reference contracts:
  - `PRODUCT.md`
  - `context/TECH.md`
  - `docs/ROADMAP.md`
