---
type: design-tdd
repos:
  - identifier: Decode-Disc/agentic-resilience-workb
    sha: b5752a39c5d7f975c9c956146954e070115b1bbd
flow: TDD
status: approved
---

# Enforce a 2,500-line limit on maintained code files

This follows the [completed fixture and documentary test split](55-tdd-file-size-guardrails.md). It covers all current violations in maintained project code and makes the limit part of the normal lint command.

## System Design

### One lint failure for every oversized code file

The limit is inclusive. A file with 2,500 physical lines passes. A file with 2,501 fails. Count blank lines, comments, and a nonempty final line without a line terminator. A terminal newline closes the last line. Each violation reports the path, actual count, and limit. The same check runs locally and through the existing Quality job.

```text
Quality job → pnpm check → pnpm lint → file-size check
                                       ├─ ≤ 2,500 lines → pass
                                       └─ > 2,500 lines → error with path and count
```

The installed Biome 2.5.3 accepted a 2,501-line TypeScript file whose final 2,500 lines were comments with `maxLines: 2500` and `skipBlankLines: false`. The same probe failed when the code was on the last line. A dedicated physical-line check preserves the requested accounting independently of parser coverage, Biome include patterns, and inline suppression comments.

### The limit covers maintained JavaScript and TypeScript

The user approved JavaScript and TypeScript coverage, including application code, tooling, tests, and authored test helpers. Scan tracked files and non-ignored new files. Explicit exclusions cover generated code, vendored skill implementations, and frozen archives or references. Existing violations receive zero exemptions. Other languages and data formats fall outside the approved scope.

### Current files above the limit

| File | Lines |
| --- | ---: |
| `src/__tests__/config/qualification-campaign.test.mjs` | 4,721 |
| `src/__tests__/convex/execution/workbench-native-interface.test.ts` | 4,611 |
| `src/__tests__/convex/execution/pi-native-transport.test.ts` | 3,685 |
| `scripts/evaluations/workbench-browser/campaign.ts` | 3,175 |
| `convex/execution/fixtures.ts` | 3,090 |
| `convex/execution/invocationLifecycle.ts` | 2,906 |
| `convex/domain/sourceSelectionPolicy.ts` | 2,689 |
| `src/__tests__/convex/execution/native-state-observations.test.ts` | 2,641 |
| `src/__tests__/config/local-runtime.test.ts` | 2,618 |

The inventory also found two frozen TypeScript snapshots and the vendored Impeccable browser script above the threshold. The previous split already brought `convex/e2eFixtures.ts` and the documentary control suites below the limit.

## Program Design

### Lint counts bytes from the working tree

```text
pnpm lint
└── scripts/check-file-lines.ts
    ├── git ls-files --cached --others --exclude-standard -z
    ├── select maintained JS/TS files by extension and explicit exclusions
    └── report each path over 2,500 lines and exit 1 if any exceed the limit
```

Use one standalone Node script in the existing lint chain. Cover `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, and `.cts`, including authored `.d.ts` files. Resolve the Git paths from the checkout used by `pnpm lint` and inspect current working-tree files. Deduplicate paths and sort diagnostics. Skip deleted files, keep other scan or read failures visible, and avoid following symlinks. Count LF, CRLF, and lone CR as one terminator each without parsing the source. The checker owns the threshold and exclusion paths. Start with the generated Convex tree and TanStack route tree, `archive/`, workflow evidence under `.agents/artifacts/`, and the four vendored skill directories that currently ship JS/TS. Verify each active fixture remains in scope. Document the rule and command under the coding rules in `AGENTS.md`.

### Move code behind stable Convex and campaign entry points

| Existing owner | Proposed split | Contract to verify |
| --- | --- | --- |
| `convex/execution/fixtures.ts` | Extract the Sources and qualification inspection queries and their shared projection helpers. Keep validators with the extracted handlers where useful and share the existing retained fixture ownership check. | Preserve every `execution/fixtures:*` name, validator, read guard, and transaction. The fixture file exports 36 declarations today, including two ordinary functions. |
| `convex/execution/invocationLifecycle.ts` | Move the complete `finish` handler into `invocationResponseAdoption.ts`. Keep `finish` registered in `invocationLifecycle.ts` and call the extracted handler in the original mutation context. | Preserve argument and return validators, the retained `invocations:finish` alias, mutation atomicity, receipt identity, and operation request order. The Tier 2 traversal must reach the extracted handler. |
| `convex/domain/sourceSelectionPolicy.ts` | Extract the documentary-use and control-projection block into `documentaryUsePolicy.ts`. Update its consumers to import from that owner. | Preserve Source ranking, coverage, policy version, and all contribution and need permissions. |
| `scripts/evaluations/workbench-browser/campaign.ts` | Extract evidence-bound assessment, including evidence navigation, review validation, persistence, and handoff, into `campaign-assessment.ts`. Keep archive identity and lifecycle orchestration with the campaign. | Preserve the CLI commands, exit states, worktree lock, retained artifact formats, and dispatch and settlement order. `campaign-review.ts` imports assessment functions from their new owner. |

```text
internal.execution.invocationLifecycle.finish
└── invocationResponseAdoption.ts → adopt an operation or terminal response

qualify.ts → campaign.ts → campaign-assessment.ts
                └─ existing reviewer invocation → campaign-review.ts
                                                      └─ campaign-assessment.ts
```

`fixtureRunScope.ts` owns both fixture guards. `readLocalFixtureRun` checks retained provenance and ownership for historical inspection. `requireLocalFixtureRun` additionally checks the active context for callers that require it. The registrations, extracted `fixtureQualificationInspection.ts` handlers, and `qualificationInitialFixtureSetup.ts` import the appropriate guard from the same owner.

`invocationResponseAdoption.ts` owns the existing progress settlement projection, also used by `settle`. `invocationCompletionPreparation.ts` owns prepared reply and result validators, key construction, and reply basis and resolution. The registered preparation queries and stage mutations keep their paths and use these shared rules. `authority.ts` owns `dossierAcceptsDiagnostics`. `operations.ts` owns `hasOutstandingOperations`. These dependencies are one-way from the registrations and adoption handler to the rule owners. Add the adoption module only to the path allowances for `persistOperationRequest`, `lastSettledInvocationId`, `noProgressTurns`, and `recoveryRead` that it takes over.

Keep new Convex modules plain and any `internal.*` references inside function bodies. Diff generated API types against the baseline and check the registered and string-addressed names independently. In `protocol.ts`, share the campaign suite paths between the Node and Biome preflight commands. Include any extracted campaign test setup and fixture inspection and ownership modules in the existing focused Biome command. Verify path membership through the existing preflight executor test boundary.

### Keep each test case and its setup with the same runner

| Existing suite | Target grouping | Observed baseline |
| --- | --- | ---: |
| `qualification-campaign.test.mjs` | Campaign mandate and lifecycle, frozen evidence and assessment reconciliation, native reviewer transport and configuration. Keep Node’s `*.test.mjs` discovery. | 132 passed |
| `workbench-native-interface.test.ts` | Native conversation and recovery, public reading and discovery, and conditional framing with read provenance. Carry the DNS mock and cleanup into every suite that uses them. | 57 collected |
| `pi-native-transport.test.ts` | Request and receipt durability, compaction and capacity, and native completion. Share its existing transport fixture and cleanup. | 64 collected |
| `native-state-observations.test.ts` | Persisted observation projection and native delivery and replay. Preserve Sources activation and state restoration in each suite. | 37 collected |
| `local-runtime.test.ts` | Move the disposable checkout, server and process setup into `src/__tests__/setup/local-runtime.ts`. Keep the cases together to preserve their current file-level scheduling. | 73 collected |

Extract shared test setup where multiple suites need it. Preserve every parameterized case, assertion, fake provider boundary, and timeout. Keep fixture configuration and teardown together so each test file cleans up the resources it creates.

### Prove the lint boundary and characterize the refactor

1. Before implementing the lint check, demonstrate that the current `pnpm lint` has no size failure for an oversized valid test file. Then require the real checker to reject the 2,501-line case with the path and count and to accept the 2,500-line case. A disposable Git repository covers untracked and edited tracked source, blank and trailing comment lines, newline variants, generated exclusions, deleted paths, and symlinks. Place an oversized authored fixture alongside a generated exclusion to prove active fixtures are covered. Exercise the normal lint command with and without the violation in a disposable checkout.
2. Before moving code, run the affected suites and save the exact expanded case names and exit outcomes. After the split, compare the name multisets and rerun the cases through their real Node and Vitest discovery. Check that the Workbench suites still resolve the deterministic DNS mock. Temporarily break one shared cleanup hook and confirm that its consumer suites fail, then restore it. Use the existing campaign environment hook when splitting its Node suites and verify it restores the previous value.
3. Exercise the registered execution, fixture and Sources policy boundaries with existing integration tests, including refusals and replay. Verify that preflight invokes each split campaign suite and lints the extracted support files. Verify that the execution checker accepts the moved protected calls in their new owner, rejects the same calls from an unrelated sibling, and detects a forbidden dependency reached through the adoption handler.
4. After the changes stabilize, run `pnpm lint`, `pnpm typecheck`, `pnpm docs:check`, and focused formatting and behavior checks. Confirm a successful local Convex watcher push and run a representative fixture smoke check through the published functions. Verify the checker reports zero violations. Use the local fixture runner and deterministic transport mocks for campaign validation.

## Patterns to Follow

- `package.json` already runs repository-specific checks from `pnpm lint`. `.github/workflows/quality.yml` calls `pnpm check`, which includes lint.
- The earlier split kept registered Convex paths intact and compared the Vitest case names before and after reorganizing suites. The campaign protocol tests use Node’s test runner through `pnpm test:protocol`.
