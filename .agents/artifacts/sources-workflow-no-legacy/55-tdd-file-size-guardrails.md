---
type: design-tdd
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: "2fbcd5f4e4db40716884b18c97ace145a8060b3e"
flow: TDD
status: approved
---

# Code files under 2500 lines

A strict 2500-line ceiling applies to every code file, tests included. This slice splits both files over that ceiling that [plan 54](54-structure-outline-documentary-revisions.md) touched. `convex/execution/operations.ts` is already compliant at 2194 lines and stays unchanged. [Request context](52-research-documentary-revisions.md)

## System Design

### Two files fail the ceiling for different reasons

| File | Lines | What makes extraction hard |
| --- | ---: | --- |
| `src/__tests__/convex/sources/documentary-control-integration.test.ts` | 5076 | 55 test declarations (73 expanded cases), no `describe` blocks, 11 interleaved helpers plus a DNS mock and `afterEach` shared across every cluster. |
| `convex/e2eFixtures.ts` | 3430 | 17 registered queries, mutations and actions plus one `workflow.define`, whose paths are call contracts, and shared keys, validators and a seed pipeline used by several clusters. |

The test file can be split into sibling suites that Vitest discovers normally. Its helpers and hooks move to one shared harness; no production boundary changes. The fixture file is different:

```text
convex/execution/fixtures.ts ─┐
src/__tests__/convex/e2e/*   ─┼─▶ internal.e2eFixtures.<name>
e2e/support/*                ─┤
scripts/evaluations/*        ─┘
```

**Complexity arbitration.** Splitting localizes each scenario family and keeps the existing contract; it removes no behavior and adds no speculative abstraction. Plain TypeScript modules keep every existing Convex path. Keeping whole handlers in one file only to avoid indirection would retain the smell, so extraction is justified.

### Decision 1 — resolved: keep the fixture function paths

The user chose **Option A**. `convex/e2eFixtures.ts` keeps 17 validator-and-delegation wrappers and the unchanged inline workflow; all 18 paths stay available to typed and string callers. Generated `convex/_generated/api.d.ts` gains namespaces for the new plain modules; its diff must be reviewed with no existing path, name or validator changed.

Option B was rejected because it changes callers whose names are partly strings TypeScript cannot check, and because it exceeds this slice. Moving only shared helpers was rejected: it saves about 266 lines and leaves the module above the ceiling.

## Program Design

### The fixture module keeps registrations, implementation moves to scenario modules

```diff
 convex/
 ├── e2eFixtures.ts               # 17 wrappers, validators, inline workflow
+├── e2eFixtureSeeding.ts         # shared keys, validators, refs, text, pipeline
+├── e2eFixturesSourceReview.ts   # seed, inspect, reading commit, scale
+├── e2eFixturesEvidenceMatrix.ts # matrix and recorded-replay scenarios
+├── e2eFixturesPreparation.ts    # interrupted reading, phase advance, pagination
+└── e2eFixturesDocumentary.ts    # documentary revision seed and inspection
```

A wrapper keeps the registration's exact validators and delegates only:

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

Existing guards move verbatim with their handler; none is added, removed or normalized. Some fixtures use `E2E_FIXTURES_ENABLED`, some also check a loopback host, and `seedAdministrationPaginationScenario` relies on browser-owner checks instead. `sourceReviewWorkflow` stays defined in `e2eFixtures.ts` with its inline `step` handler and `Promise<null>` annotation.

Scenario handlers receive typed `QueryCtx`, `MutationCtx` or `ActionCtx` from `_generated/server`, never `any`. They keep calling sibling fixtures through `internal.e2eFixtures.*`: those calls preserve subtransactions and guards and must not become direct imports. This is a type-level cycle only; runtime references come from `anyApi`.

### Shared seeding helpers have one owner

`e2eFixtureSeeding.ts` owns `fixtureReservationKey`, `sourceReviewFixtureResultValidator`, `SourceReviewFixtureResult`, `recordedSourceMetadata`, `evidenceMatrixScenarioValidator`, `recordedReadingValidator`, the function-reference and text constants, `assertSourceReadingFixtureReplay`, `sourceComparisonFixturePrimaryText`, `findSeededRun`, `EvidenceMatrixSeedPipelineDependencies`, `executeEvidenceMatrixSeedPipeline` and `storeFixtureArtifact`, plus `DOCUMENTARY_PASSAGE` and `FINANCE_PASSAGE`. Every other module imports from this owner; nothing is re-exported from `e2eFixtures.ts`.

### Decision 2 — resolved: the seed pipeline moves to its owner

The user chose **P2**. The only direct TypeScript import changes:

```diff
- import { executeEvidenceMatrixSeedPipeline } from "@convex/e2eFixtures";
+ import { executeEvidenceMatrixSeedPipeline } from "@convex/e2eFixtureSeeding";
```

All `internal.e2eFixtures.*` callers stay untouched.

### The test file becomes four suites plus one harness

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

Each suite imports the harness first. The DNS `vi.mock` and the four-line `afterEach` stay in the harness. The only additions to moved test bodies are four DNS assertions, one per suite, inside existing tests; no test name is added. These assertions make mock loss deterministic and are the sole exception to verbatim movement.

### Characterization covers both splits

- Before the test split, record `vitest list` case names. After the split, strip the `[node] <path> > ` prefix, sort and compare the name multisets; require 73 names, no `[skipped]` or `[todo]`, and zero skips in the run summary.
- Before the fixture split, record results for the five fixture test files and freeze both the set of 18 registered fixture names and every `e2eFixtures:<name>` string in live callers. Require identical sets afterwards.
- Four temporary mutations, each restored: change `returns: v.literal(true)` at `advanceSourcePreparationFixture` to reject its real return, make the harness `afterEach` throw, delete the mocked `lookup` export from the harness, and change one `mockControlReply` permitted use. Each must fail a named gate.
- Diff review verifies the 18 validator lines and four cleanup calls; throwing `afterEach` proves hook registration, not each cleanup call individually.

## Validation

- `pnpm exec vitest list src/__tests__/convex/sources/documentary-control-integration.test.ts` before splitting, then `pnpm exec vitest run` on the four new suites with normalized name comparison.
- `pnpm exec vitest run` on the five fixture test files and on `src/__tests__/e2e/source-utility-preparation.test.ts`; the latter exercises the recorded-replay audit path but does not call a fixture, so string-name coverage comes from the frozen name sets.
- `pnpm convex:check` and `pnpm typecheck`; add return annotations only where the new type-level cycle breaks inference.
- Scoped Biome checks on changed files, plus `node --experimental-strip-types scripts/check-execution-boundaries.ts`.
- `wc -l` on every changed and new code file: each must be under 2500.
- Review the generated `convex/_generated/api.d.ts` diff: namespaces only for the new plain modules, no changed existing path.
- After Convex edits, require one successful local watcher push, then exercise one fixture scenario. Do not start a second watcher. If E2E fixtures are enabled for that check, remove `E2E_FIXTURES_ENABLED` at teardown.
- No documentation change is planned, so `pnpm docs:check` is not a gate for this slice.

## Patterns to Follow

- Related test suites live as siblings in `src/__tests__/convex/sources/` and import shared setup from `@/__tests__/setup/`, for example `src/__tests__/setup/sources-mission.ts`.
- Convex functions are registered where they are exported; `convex/_generated/ai/guidelines.md` maps `convex/filename.ts` to `internal.filename.name` and warns about circularity.
- Internal fixture calls use generated `internal` references; external CLI callers use `e2eFixtures:<name>` strings.
- Biome organizes imports; a dedicated harness import must be kept at the top of each suite and exempted from sorting.

## Scope

- No behavior, validation, authorization or analyst-facing copy changes. The four DNS assertions are test-only additions that keep the same test names.
- No new Convex tables, indexes, environment variables or package dependencies.
- Only the two files that split, their new sibling modules, the shared test harness and the one direct pipeline import change.
- Generated Convex types may gain namespaces but no existing path changes.
- Repository-wide enforcement of the ceiling remains a separate follow-up. Four code files remain above it after this slice: `scripts/evaluations/workbench-browser/campaign.ts` (3175), `convex/execution/fixtures.ts` (3090), `convex/execution/invocationLifecycle.ts` (2906) and `convex/domain/sourceSelectionPolicy.ts` (2689).
