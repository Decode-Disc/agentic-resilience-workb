# Execution Latency Rules

Convex evaluates a mutation's whole module closure on every call, and an agent turn makes about twenty calls. What the hot-path modules load, and how often they are called, is therefore waiting time for the analyst.

- **Keep hot-path modules light.** `piStore.ts`, `piControl.ts`, `piControlReads.ts` and `providerCallReceipts.ts` reach only `convex/server`, `convex/values` and `convex-helpers/validators` outside this repository, directly or through other files. [check-execution-boundaries.ts](../../scripts/check-execution-boundaries.ts) lists these modules and enforces this.
- **Split a file rather than raise the ceiling.** [check-hot-path-bundles.ts](../../scripts/check-hot-path-bundles.ts) caps what the mutation modules load. Convex loads whole files, so importing one constant from a file that also parses documents loads the parser.
- **Do not add calls to the steady tool loop.** [pi-mission.test.ts](../../src/__tests__/convex/execution/pi-mission.test.ts) caps the mutations of a four-turn mission.
