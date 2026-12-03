# Framing dependency and performance review, 3 December 2026

The production pnpm audit went from 112 entries (6 critical, 41 high, 56 moderate and 9 low) to four. The final audit including development dependencies reported the same four entries. The npm-managed standalone browser service is outside this audit.

| Remaining package | Severity | Scope and next opportunity |
| --- | --- | --- |
| cross-spawn 7.0.6 | Critical | The advisory concerns Windows batch commands. This measurement host runs Linux. The fix in 7.1.0 becomes eligible under the seven-day release-age policy on 5 December at 18:48:48 UTC. Some Pi packages pin the affected version exactly. |
| Zod 3.25.76 | High | Transitive consumers including exa-js still request Zod 3. The application now uses 4.6.7. Updating transitive consumers requires checking their Zod 3 contracts. |
| minimatch 10.2.6 | Moderate (two advisories) | The shadcn tooling chain still requests major 10. A reachable application path accepting an untrusted glob was not established. |

## Local Convex measurements

Across 54 successful, uncached workbench snapshots, elapsed time was 477 ms at the median and 1,265 ms at p95. Median and p95 document counts were 20 and 30. These times include the entire snapshot on a shared development host.

The production citation projection was exercised against two existing browser-test dossiers. One citation required two document reads and returned 3,049 bytes. Two candidates citing the same passage still required two reads and returned 6,035 bytes. Each configuration ran once for warmup and seven more times for measurement, with projection disabled and enabled separately. Timing varied between samples. This establishes passage-read reuse and repeated outgoing excerpt text. It does not establish savings from splitting the reactive query. Six distinct citations were not measured.

Retained reasoning was staged through the production write path on an isolated local Convex instance using synthetic text sizes and actual storage transactions. Each row excludes a warmup and reports seven trials. Timings cover staging through the final write.

| Input | Fragments | Median | Range |
| --- | ---: | ---: | ---: |
| 8 KiB | 1 | 207 ms | 182–236 ms |
| 64 KiB | 2 | 389 ms | 322–461 ms |
| 256 KiB | 5 | 858 ms | 818–1,659 ms |
| 1 MiB | 18 | 4,540 ms | 4,068–6,677 ms |

Large reasoning bodies can delay completion by seconds. None of the 100 most recent local invocations examined contained a retained reasoning body. The frequency and analyst-visible impact of large bodies remain unestablished. The measurements did not justify changing the snapshot or storage path in this batch.

## Compatibility and verification

Zod compacted nullable strings and numbers into JSON Schema type arrays. This changed the serialized representation of 141 of the 242 registered result contracts and blocked admission of a previously valid simulated research program. Preserving the existing union representation at the result-schema boundary restored all 242 contracts exactly. Offline recalibration then reproduced both checked-in profile files byte for byte, including the 1,700 active profiles. The unchanged simulation test saved three questions, and a read-only query verified the retained contract fingerprint in the local Convex runtime.

Validation used a detached copy of commit `eed7b544` with the dependency changes and compatibility fix. All 267 protocol tests passed. Vitest passed 3,732 of 3,735 tests in the full run. Two startup tests required port 5173, occupied by the shared development server. Both also failed on the original lockfile and passed with the updated lockfile in an isolated network namespace. The third test waits for a partial provider response to reach durable storage before cancellation. Its timing-sensitive assertion also failed with the original lockfile, and the test passed on its own with the updated lockfile. The client and server production builds passed separately. These checks exclude concurrent UI edits from the main thread.

Delivery receipt for revision eed7b544 with the local audit changes: agentic-resilience-workbench / Codex / dependency-performance-review / dec03-framing-dependency-performance-v1, message 1314, receipt `~/.local/state/agent-stack/notify/5e5b01b7bdf70ea35a704897ac5da8e0a458d92e0b2bfd9a477f5dc4f582cfa8.json`.

The follow-up corrected the two startup tests and made web fixture preparation mandatory in the test launcher. All 74 local runtime tests passed with the developer server listening on 5173. The complete project suite was not rerun for this test-only correction. Delivery receipt for the local changes on eed7b544: agentic-resilience-workbench / Codex / local-runtime-fixture-isolation / dec03-web-fixture-ports-v1, message 1315, receipt `~/.local/state/agent-stack/notify/c0ad3bcc4a9f59d501b00fbf9a90ccf16cbfcf4b49f75efdfaec029e9fb07c34.json`.
