---
type: implementation
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: "5cdad7a4324611f39aa196b5924d656110f9c174"
flow: tdd
status: completed
---

# Repository file-size limit implementation

Implements the approved [technical design](57-tdd-repository-file-size-limit.md) on branch `t3/implement-sources-workflow-no-legacy`, based on commit `5cdad7a4324611f39aa196b5924d656110f9c174`. Verification date 2026-11-29. No commit, push, dependency change, deployment or paid qualification was performed.

## Delivered behavior

| Boundary | Result |
| --- | --- |
| Lint gate | `scripts/check-file-lines.ts` counts physical JS/TS lines from `git ls-files --cached --others --exclude-standard -z`; 2,500 passes and 2,501 reports path, count and limit. Generated Convex output, the TanStack route tree, archives, workflow evidence and the four vendored skill directories with JS/TS are excluded; no other exemptions exist. The rule and command are documented in `AGENTS.md` and run from `pnpm lint` in the Quality job. |
| Resource ownership | The git inventory capture bound comes from `GIT_INVENTORY_MAX_BUFFER_BYTES` in the canonical `convex/resourcePolicy.ts` owner, not a caller-local default. |
| Production splits | `documentaryUsePolicy.ts`, `fixtureRunScope.ts`, `fixtureQualificationInspection.ts`, `invocationResponseAdoption.ts`, `invocationCompletionPreparation.ts` and `campaign-assessment.ts` own the extracted blocks. All 34 registered `execution/fixtures:*` functions and the `initialCampaignWorkbenchModel` export remain, with `requireLocalFixtureRun` relocated to `fixtureRunScope.ts`; all validators, guards and transactions, the `invocations:finish` alias, Source ranking and permissions, and campaign CLI commands, exit states, lock and artifact formats are preserved. The execution-boundary checker treats the adoption module as Tier 2 and grants it only the four protected path allowances it takes over. |
| Test splits | Five suites were divided by their designed groupings with exact expanded-name multisets preserved: 132 campaign Node cases, 57 Workbench native-interface cases, 64 Pi transport cases, 37 native-state cases and 73 local-runtime cases. Shared setup owners carry the campaign environment hook, DNS mock, transport fixture, Sources activation and runtime process lifecycle. |

`convex/_generated/api.d.ts` remains byte-identical (`cfcf2afdf7c5b5983fa28edd88e514f6cd3e72aed00f6a12ca6e3ab65d6d72cc`): no registered function path or string-addressed name moved, so no generated type drift was introduced. The largest retained maintained file is 2,486 lines.

## Verification

- RED: before the gate was wired, the checker reported all nine files above the ceiling; the focused checker suite covers 2,500/2,501 boundaries, LF/CRLF/lone CR and unterminated final lines, untracked and deleted paths, symlinks, authored fixtures beside generated exclusions, and both direct invocation and `pnpm lint` in disposable git checkouts.
- `pnpm lint` exit 0 (line, import, execution-ownership and resource-policy checks passed); `pnpm typecheck` exit 0; `pnpm docs:check` exit 0; `pnpm format:check` exit 0; `git diff --check` exit 0; `node --experimental-strip-types scripts/check-file-lines.ts` → `File line limit passed.`
- `pnpm test` exit 0: 256 protocol tests and 3,620 Vitest tests passed across 362 files. Focused suites separately confirmed identical expanded-name multisets and the same 132/57/64/37/73 counts, with cleanup-hook falsification for the Workbench and Pi transport splits.
- The boundary checker's negative probes confirmed that the moved protected calls are accepted only in the adoption owner, rejected from an unrelated sibling, and that a heavy-runtime dependency through the adoption module is detected transitively from `invocationLifecycle.ts`. Six regression tests added after review were each falsified by a temporary mutation (tracked-file scanning, lint wiring, Pi transport cleanup, campaign environment restoration, adoption allowance and preflight path membership); every mutation failed its targeted test and was restored.
- The focused qualification preflight now runs and lints all three split campaign suites plus the extracted setup and fixture owners; `biome check` over its expanded path list is clean, and an executor-boundary test asserts that path membership.

## Review

The local Convex deployment is not configured in this worktree (`.env.local` is absent), so `convex codegen`, a watcher push and the published-function smoke check could not be executed. Runtime verification remains pending; the change introduces no registered function or schema change, and both typecheck passes and the deterministic suite passed. The next coherent slice is a local deployment configuration followed by one watcher push and a representative fixture smoke check.
