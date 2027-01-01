# Hot-Path Execution and Lease Isolation Invariants

Read this reference when editing Tier 1 Convex execution modules (`piStore`, `piControl`, `piControlReads`, `providerCallReceipts`), `pi-durable` lease boundaries, local `ctx.db` operations, or `scripts/evaluations/qualification/protocol.ts` tests.

## Hot-Path Module Closure and Bundle Ceiling

`convex-local-backend` reuses warm V8 isolates for queries but evaluates the full transitive module closure on every mutation and V8 action.

- **Tier 1 allowlist and ceiling:** Keep `piStore`, `piControl`, `piControlReads`, and `providerCallReceipts` restricted to the `check-execution-boundaries.ts` external allowlist (`convex/server`, `convex/values`, `convex-helpers/validators`) and within the loaded-size ceiling enforced by `check-hot-path-bundles.ts`.
- **Local DB operations:** Route pure `ctx.db` local operations through `operations.executeLocal` instead of adding a V8 `internalAction` hop.

## Lease Enforcement (`piLease`) and Preflight Tests

- **Paid and mutating boundaries:** Enforce `piLease` (`sessionId`, `writer`, `epoch`, `leaseUntil > now`) at every paid or mutating `pi-durable` boundary: `invocations.begin`, `stageRequest`, `retainRequest`, `authorizeDispatch`, `recordMissionModelAttempt`/`recordAttempt`, and `operations.claim`/`executeLocal`/`settleLocalRollback`.
- **Post-dispatch factual retention:** Keep `recordModelReply`, `observeGeneration`, and `requestBilling` generation-only, and never retain `pi_writer_fenced` as an invocation output.
- **Preflight tests:** In `scripts/evaluations/qualification/protocol.ts` tests, use temporary `git init` checkouts when testing preflight mechanics instead of hashing the full repository repeatedly.
