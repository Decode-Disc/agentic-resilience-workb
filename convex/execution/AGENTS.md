# Execution Hot-Path Invariants (`convex/execution/`)

These scoped rules protect the Convex execution latency and isolation invariants enforced by [scripts/check-execution-boundaries.ts](../../scripts/check-execution-boundaries.ts), [biome.json](../../biome.json), and [pi-mission.test.ts](../../src/__tests__/convex/execution/pi-mission.test.ts). For full harness development procedures, load [workbench-harness-development](../../.agents/skills/workbench-harness-development/SKILL.md).

## Tier 1 Isolation

- Keep `piStore.ts`, `piControl.ts`, `piControlReads.ts`, and `providerCallReceipts.ts` strictly free of heavy SDKs (`@mariozechner/*`, `ai`, `@ai-sdk/*`, `zod`, `node:*`, `@convex-dev/*`) — both directly and transitively through `@convex/*` helpers. Only `convex/server`, `convex/values`, and `convex-helpers/validators` are allowed external imports, and Tier 1 mutation modules must stay under the `300 KB` transitive source ceiling.
- Keep cold-path model and tool drivers in Tier 2 (`piRuntime.ts`, `piOperations.ts`, `piOperationAction.ts`) so hot-path Convex mutations never pay LLM-SDK cold-start or bundling overhead.

## Lease Fencing and Per-Turn RPC Budget

- Enforce `piLease` (`writerToken`) at paid and mutating boundaries (`piLease` claim/renew, `recordProviderCallStart`, and operation dispatch). Do not pass `writerToken` through post-dispatch retention or commit paths (`retainPiOperationOutcome`, `commitPiOperationAndContinue`), which remain generation-fenced only so an already-executed external effect is never lost or turned into a `pi_writer_fenced` error.
- Avoid adding extra per-turn Convex reads, writes, or lease renewals on the steady-state tool loop; keep changes within the per-turn RPC and mutation budget asserted in `pi-mission.test.ts`.

## Required Verification After Edits Here

- Run `pnpm exec biome check` on touched files, `node --experimental-strip-types scripts/check-execution-boundaries.ts`, and `pnpm exec vitest run src/__tests__/config/execution-boundaries.test.ts src/__tests__/convex/execution/pi-mission.test.ts`.
