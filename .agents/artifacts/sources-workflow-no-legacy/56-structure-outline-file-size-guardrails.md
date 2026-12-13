---
type: structure-outline
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: "c575ea8c8fc7f4e75b1ced862a43de90a7c9b4b6"
flow: TDD
status: ready-for-review
---

# Code files under 2500 lines

Split the two files that exceed the ceiling into focused siblings while keeping every behavior, Convex path and caller. The [technical design](55-tdd-file-size-guardrails.md) was pinned at `2fbcd5f4`; the three file sizes are unchanged at the current baseline. `convex/execution/operations.ts` stays untouched.

## Desired End State

Every code file changed by this slice is under 2500 lines. The documentary-control suite runs as four files with the same 73 expanded case names and no skips. `e2eFixtures.ts` keeps 17 validator-and-delegation wrappers plus one unchanged inline workflow, with scenario bodies in four plain modules and shared seeding code in one owner. No `internal.e2eFixtures.*` path or string fixture name changes.

## Implementation Overview

- [x] Phase 1: Record the behavior baselines for both splits
- [x] Phase 2: Split the documentary-control suite into four files and one harness
- [x] Phase 3: Extract the shared seeding module and move the one direct import
- [x] Phase 4: Move fixture scenario bodies behind the unchanged registrations

## Phase 1: Record the behavior baselines for both splits

No production change. Later phases need a precise comparison target; a line count alone cannot detect a lost test, validator or string caller.

### Change Outline

```text
record  vitest list → 73 expanded case names
record  fixture results → five Vitest files + recorded-replay audit test
record  registration names → 17 internal* wrappers + sourceReviewWorkflow
record  e2eFixtures:<name> strings → every live caller in convex, src, e2e, scripts
record  original line counts → 5076 / 3430 / 2194
```

Keep the outputs in the implementation handoff. Do not add a committed report.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest list src/__tests__/convex/sources/documentary-control-integration.test.ts` yields 73 cases with no `[skipped]` or `[todo]`.
- [x] `pnpm exec vitest run` on `src/__tests__/convex/e2e/evidence-matrix-fixture.test.ts`, `src/__tests__/convex/e2e/source-review-fixture.test.ts`, `src/__tests__/convex/e2e/documentary-revision-fixture.test.ts`, `src/__tests__/convex/execution/browser-qualification.test.ts` and `src/__tests__/convex/research-runs/run-workspace-separation.test.ts` passes.
- [x] `pnpm exec vitest run src/__tests__/e2e/source-utility-preparation.test.ts` passes; its audit invocation runs `node --experimental-strip-types scripts/evaluations/source-selection/source-utility.ts` with the recorded fixture at `src/__tests__/fixtures/source-utility/adobe-recorded-replay.json.gz` and makes no provider call. It does not call a fixture, so the two recorded-fixture string names are covered by the frozen string set instead.
- [x] Freeze the registration names with `grep -oE 'export const [A-Za-z0-9_]+ = (internal(Query|Mutation|Action)|workflow\.define)' convex/e2eFixtures.ts | awk '{print $3}' | sort -u`.
- [x] Freeze live string callers with `grep -rhoE 'e2eFixtures:[A-Za-z0-9_]+' convex src e2e scripts --include='*.ts' --include='*.tsx' --include='*.mjs' | sort -u`.

#### Manual Verification

None. The evidence is command output.

## Phase 2: Split the documentary-control suite into four files and one harness

The test file is pure test code, so this is the lowest-risk split and gives an immediate file under the ceiling.

### Change Outline

```diff
 src/__tests__/
 ├── setup/
+│   └── documentary-control.ts   # imports, DNS mock, afterEach, 11 exported helpers
 └── convex/sources/
-    └── documentary-control-integration.test.ts   # 5076 lines
+    ├── documentary-control-scheduling.test.ts    # original 65–1327
+    ├── documentary-control-recovery.test.ts      # original 1328–2680
+    ├── documentary-control-cancellation.test.ts  # original 2681–3652
+    └── documentary-control-revisions.test.ts     # original 3654–5076
```

All 11 helpers are removed from the copied ranges and imported from the harness: `documentaryControlFixture` (883–926), `fixture` (928–940), `mockControlReply` (942–1006), `settleUnusableExaminations` (1145–1167), `registeredSourcesWorker` (1998–2010), `fixtureExaminationReply` (2362–2390), `submitDocumentaryRevision` (3574–3610), `qualifiedContribution` (3612–3624), `attributedControl` (3626–3639), `revisionReader` (3641–3652) and `twoRevisionFixture` (4883–4949).

Each suite imports the harness first and has a dedicated import line exempted from Biome import sorting. The DNS `vi.mock` and four-line `afterEach` stay in the harness. One DNS assertion per suite, inside an existing test, checks `lookup("openrouter.ai")` returns `[{ address: "93.184.216.34", family: 4 }]`. These four assertions are the only additions; every other moved body is verbatim and no test name is added.

### Validation

#### Automated Verification

- [x] Strip `^\[node\] .*?\.test\.ts > ` from `pnpm exec vitest list` output for the four suites, sort, and compare the name multiset with the 73-case baseline; require zero `[skipped]` and zero `[todo]`. A count-only comparison is not accepted.
- [x] `pnpm exec vitest run` on the four suites passes with zero skipped tests.
- [x] `wc -l` on each new file is below 2500.
- [x] `pnpm typecheck` and scoped Biome checks on the changed files pass.
- [x] Three temporary mutations fail their gates and are restored: delete the mocked `lookup` export from the harness so all four DNS assertions fail; make the harness `afterEach` throw so all four suites fail; change one `mockControlReply` permitted use so the affected suites fail.

#### Manual Verification

None. No user-visible surface changes.

## Phase 3: Extract the shared seeding module and move the one direct import

Establish one owner for the helpers before moving handlers, so Phase 4 never imports private names from `e2eFixtures.ts`.

### Change Outline

```diff
 convex/
+├── e2eFixtureSeeding.ts   # keys, validators, refs, text, pipeline, storage helper
 └── e2eFixtures.ts         # imports the helpers it still uses
```

`e2eFixtureSeeding.ts` owns `fixtureReservationKey`, `sourceReviewFixtureResultValidator`, `SourceReviewFixtureResult`, `recordedSourceMetadata`, `evidenceMatrixScenarioValidator`, `recordedReadingValidator`, the function-reference and text constants, `assertSourceReadingFixtureReplay`, `sourceComparisonFixturePrimaryText`, `findSeededRun`, `EvidenceMatrixSeedPipelineDependencies`, `executeEvidenceMatrixSeedPipeline` and `storeFixtureArtifact`, plus the documentary passage constants. No registration moves in this phase.

```diff
- import { executeEvidenceMatrixSeedPipeline } from "@convex/e2eFixtures";
+ import { executeEvidenceMatrixSeedPipeline } from "@convex/e2eFixtureSeeding";
```

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run src/__tests__/convex/e2e/evidence-matrix-fixture.test.ts` passes.
- [x] `pnpm convex:check` and `pnpm typecheck` pass.
- [x] Scoped Biome checks on the changed files pass.
- [x] `wc -l` on `e2eFixtureSeeding.ts` is below 2500.

#### Manual Verification

None. No user-visible surface changes.

## Phase 4: Move fixture scenario bodies behind the unchanged registrations ✅

This is the higher-risk phase: handlers carry guards and are called through string names TypeScript cannot check. Keep every registration in place and change only the handler body.

### Change Outline

```diff
 convex/
 ├── e2eFixtures.ts               # 17 wrappers, validators, inline workflow
+├── e2eFixturesSourceReview.ts   # seed, inspect, reading commit, scale
+├── e2eFixturesEvidenceMatrix.ts # matrix and recorded-replay scenarios
+├── e2eFixturesPreparation.ts    # interrupted reading, phase advance, pagination
+└── e2eFixturesDocumentary.ts    # documentary revision seed and inspection
```

```ts
export const seedDocumentaryRevisionScenario = internalMutation({
    args: { slotKey: v.string(), fixtureKey: v.string() },
    returns: v.object({
        runId: v.id("researchRuns"),
        sourceId: v.id("sources"),
        captureId: v.id("sourceCaptures"),
        qualificationIds: v.array(v.id("aiTaskResults")),
    }),
    handler: seedDocumentaryRevision,
});
```

Existing guards move verbatim with their handler; none is added, removed or normalized. Wrappers keep validators and delegation only. `sourceReviewWorkflow` stays inline with `Promise<null>`. Scenario handlers keep calling sibling fixtures through `internal.e2eFixtures.*`.

### Validation

#### Automated Verification

- [x] `pnpm exec vitest run` on the five fixture test files and `src/__tests__/e2e/source-utility-preparation.test.ts` passes with the same results as Phase 1.
- [x] Registration names and `e2eFixtures:<name>` string sets equal the Phase 1 frozen sets exactly.
- [x] `pnpm convex:check` and `pnpm typecheck` pass; add return annotations only if the type-level cycle breaks inference.
- [x] `node --experimental-strip-types scripts/check-execution-boundaries.ts` and scoped Biome checks pass.
- [x] `wc -l` on every changed and new code file is below 2500.
- [x] Generated `convex/_generated/api.d.ts` diff shows namespaces for the new plain modules only; no existing path, name or validator changed. Diff review covers all 18 `returns:` lines and the moved guard bodies.
- [x] A temporary change of `returns: v.literal(true)` to `v.literal(false)` on `advanceSourcePreparationFixture` (`convex/e2eFixtures.ts:2697`) fails the tests calling it in `src/__tests__/convex/e2e/source-review-fixture.test.ts`; restore it afterwards.

#### Manual Verification

After Convex edits, confirm one successful local watcher push, then exercise one fixture scenario against the local backend. Do not start a second watcher. If `E2E_FIXTURES_ENABLED` is enabled for the check, remove it at teardown.

Verified on the final revision: the watcher reported two successful pushes and regenerated only the five plain-module namespaces; a source-review scenario was seeded and inspected against the local backend; the flag was absent at teardown. Args validators stay in their scenario modules as named constants because a `FunctionArgs<typeof internal.e2eFixtures.X>` annotation made the regenerated API type recurse; function-reference constants stay with their single consumer for the same reason.

## Open Questions

None. The type-level cycle is handled by the `pnpm convex:check` and `pnpm typecheck` gates; no design choice remains open.
