# Retained browser evidence — Sources citation-note disclosure

Date: 2026-11-28. Scope: [PR 10](https://github.com/Decode-Disc/agentic-resilience-workb/pull/10), captured at head `62c298156f36851c469874575259f04b0c597bd1`. The UI code is unchanged by the later evidence-only commit that adds this record.

## Scenario and actors

The analyst opens the Sources reader for one retained dossier prepared on the local Convex backend. The dossier comes from `e2eFixtures.seedDocumentaryRevisionScenario` with three retained documentary revisions: the speed statement keeps its wording while its use changes from context only to an attributed argument, and the finance statement is amended after a scoped objection. The fixture is gated by `E2E_FIXTURES_ENABLED`, loopback deployment and an active browser test context owned by the claimed `analyst-4` slot. The analyst admitted through the real anonymous sign-in and access-code flow; the generated local code and the fixture flag were removed at teardown.

Real services: local Convex backend on `127.0.0.1:3232` and the Vite web app on `127.0.0.1:5184`. Simulated dependency: the fixture's retained qualification and control records; no paid provider call was made.

## Journey and retained captures

1. **Analyst — Sources reader, seeded dossier (1440 px).** Both notes lead with the current use and its `Review reason` / `Check reason`. Each disclosure opens the earlier decision: `Why the use changed` shows `Earlier use · Context only` with its `Earlier review reason`; `Why the statement changed` shows the earlier use, earlier wording and scoped objection.

   ![Sources reader at 1440 px with both citation-note disclosures open](./2026-11-28-sources-citation-note-desktop.png)

2. **Analyst — same dossier, inline notes at 390 px.** The same two disclosures open under their passages; the selected passage and note state stay in place. Pointer clicks opened both disclosures; focusing a disclosure and pressing Enter collapsed it again. No page errors were reported.

   ![Sources reader at 390 px with both citation-note disclosures open](./2026-11-28-sources-citation-note-mobile.png)

## Checks and limits

- `pnpm check` → 352 test files / 3607 tests passed, including 52 connected-reader tests; `pnpm typecheck`, `pnpm convex:check`, scoped Biome, `pnpm docs:check` and `pnpm design:check` exited 0.
- Two review rounds over correctness, security, test adequacy, interface compatibility and performance ended APPROVE/PASS; all findings were fixed before the head above.
- The citation stepper, source switching and follow-up drafting were not rechecked in this browser session; their existing tests remain the evidence for those transitions.
- No cloud deployment, real provider examination or admitted dossier outside the local fixture was used. The local runtime was stopped after capture, so no trial URL remains available.
