# AGENTS.md

## Mission

Build the Agentic Resilience Workbench as an unsolicited application prototype to join Decoding Discontinuity: a question-led analysis workbench for Raphaëlle d'Ornano and analysts (Decoding Discontinuity and D'Ornano + Co.) examining how generative and agentic AI reshapes companies' economic position, workflow control, and value capture. Starting with US-listed technology companies from public sources, it turns a research question into an evidence-backed, inspectable economic assessment while the analyst remains the final authority.

Make the economic question, useful interpretation, and inspectable evidence immediately understandable. This is not a generic AI chat application, an autonomous investment analyst, a production SaaS platform, or a reproduction of Decoding Discontinuity's proprietary methodology (such as ARAF™ or Durable Growth Moat™). Because this prototype represents a real candidature, the author's credibility follows from usefulness to Raphaëlle and her analysts rather than showcasing AI tooling breadth; work that does not improve that usefulness or preserve its integrity must not delay the prototype.

Preserve the [product invariants and scope](PRODUCT.md#capabilities-and-constraints) and [technical contract](context/TECH.md). Never present cached, seeded, or precomputed output as live, hide failures behind optimistic wording, substitute hidden chain-of-thought for inspectable evidence, or replace useful analysis with an infrastructure display.

## Skill Routing

Load and follow the matching project skill before starting work; do not rely on passive discovery:

| Task | Required skill |
| --- | --- |
| Planning, implementing, changing, or reviewing any UI screen, component, analyst copy, control, navigation, or styling (including small fixes) | Load and follow [workbench-frontend](.agents/skills/workbench-frontend/SKILL.md) |
| Building or evolving the shared agent harness, agent definitions, prompts, versions, tool schemas, business operations, or fixing execution defects | Load and follow [workbench-harness-development](.agents/skills/workbench-harness-development/SKILL.md) |
| Qualifying the harness or model paths, comparing models/prompts/retrieval (replays or paid runs), interpreting results, or diagnosing evidence/reasoning failures | Load and follow [workbench-evaluation](.agents/skills/workbench-evaluation/SKILL.md) |
| Proposing or changing domain terms, contracts, or schemas | Load and follow [domain-modeling](.agents/skills/domain-modeling/SKILL.md) |
| Planning requests (using native planning facilities; planning never authorizes code, schema, dependency, or environment edits) | Load and follow [planning](.agents/skills/planning/SKILL.md) |
| Auditing, consolidating, or cleaning up repository documentation or resolving stale references | Load and follow [documentation-maintenance](.agents/skills/documentation-maintenance/SKILL.md) |

Subsystem rules live in [src/AGENTS.md](src/AGENTS.md) (non-linted frontend invariants) and [convex/execution/AGENTS.md](convex/execution/AGENTS.md) (hot-path execution latency). Use `convex/_generated/ai/guidelines.md` for routine Convex API, schema, and test rules.

## Document Authority and Required Reading

Read `PRODUCT.md` before product planning or implementation, `context/GLOSSARY.md` before changing domain terms or schemas, relevant sections of `context/TECH.md` before technical work, `DESIGN.md` for interface changes, `docs/ROADMAP.md` for delivery state and next work, and `context/PROJECT.md` only for deeper candidature context.

- Keep each rule in its owning document (`documentation-policy.json`, enforced by `pnpm docs:check`) and link rather than duplicating. If current references conflict, stop and identify the conflict; history never overrides current references.
- Leave `PRODUCT.md` untouched for routine implementation or UI work, and never add chronological session, run, or campaign logs to `docs/ROADMAP.md`, `context/TECH.md`, or `DESIGN.md`.
- Material product or architecture changes, new ADRs under `docs/decisions/**` (frozen for routine or UI work), and new normative documents require explicit user approval and updating `documentation-policy.json`.
- When replacing a mechanism or contract, update affected references and add dated supersession notes to historical designs. Never link tracked documentation to gitignored paths.

## Candidature Priority and Proportionality

Prioritize work in order: (1) make prepared economic analysis directly useful to Raphaëlle and her analysts; (2) make evidence provenance, uncertainty, and human control credible; (3) let the system prepare routine research while keeping analyst attention on judgment; (4) make the demonstrated path reliable enough for the five-visitor prototype; (5) add breadth, secondary integrations, and hardening only when required by a documented invariant, the next vertical slice, or measured risk.

The earliest useful demonstration path is a curated, clearly labelled showcase dossier + genuinely live company resolution and source discovery + persisted progress and the human prerequisites of the implemented path. Implement the [question-led product workflow](PRODUCT.md#operating-context) through the [technical transition contract](context/TECH.md#implementation-transition); preserve existing dossier authorization and checkpoints until their replacement is implemented and verified. This proportionality rule never permits fake progress, client-side bypasses, weakened evidence integrity, or deferred controls required by an exposed feature.

## Architecture and Implementation Discipline

Deliver coherent, well-crafted vertical slices that advance the prototype without speculative abstractions or out-of-scope features, following `docs/ROADMAP.md` unless measured evidence justifies changing order. Keeping slices focused on the prototype never excuses cutting corners on code quality, user experience, or invariants.

- **Language and prose:** Keep the application, source code, schemas, fixtures, tests, UI copy, and documentation in English even when the user communicates in French, with each prose paragraph on one physical line.
- **Research before building:** Never propose building a capability from scratch before researching how existing products, services, APIs, and open-source tools already solve it. Start research, design, or planning of a new capability with sourced findings on what works elsewhere, how it is exposed, its cost, and its fit with the evidence rules, then compare reuse, integration, and build options before designing.
- **Architectural boundaries:** Keep domain rules out of UI components, provider-specific types and model names out of domain records and workflow logic, and Convex as the state owner. Keep each decision, semantic status, presentation token, validation rule, and policy in one deep shared owner. Use `ai-sdk` for AI SDK integrations.
- **Scope authority:** Words such as `connect`, `integrate`, `refactor`, `reuse`, or `make real` never authorize a redesign, structural rewrite, or deletion of an established affordance; material product or visual changes require explicit user approval.
- **Stable keys and single active version:** Persist and test stable identity keys (such as SEC CIK) rather than mutable tickers, company names, provider availability, model IDs, or pricing. Keep one active supported version per agent definition in pre-production: bump on breaking changes (`definition_version_conflict` on older runs).
- **Clean replacement (no `archive/`):** With no hosted deployment, replacing a mechanism, contract, or agent version deletes the superseded code, prompts, predicates, skill packages, dedicated tests, and fixtures in the same PR — Git history is the archive, so never add `archive/` copies.

## Resource Policy and Adaptive Execution

- Never invent token, payload, call-count, or wall-clock cutoffs to estimate adaptive mission completion. Keep legitimate tunable limits in one canonical config owner with documented kind, unit, scope, source, and exhaustion behavior; never substitute one quantity for another (such as item count for a Convex byte ceiling).
- Never cap authorized streaming LLM responses (`text/event-stream`) by cumulative wire bytes; reserve byte bounds for untrusted or buffered non-streaming responses while streaming stays governed by token capacity, cumulative budget, and timeout/inactivity/cancellation controls. Reuse native SDK compaction before adding a custom implementation.
- Before removing an existing limit, inspect the issues, tests, and traces that motivated it. When removing or fixing an unsupported limit at one boundary, audit every sibling transport or proxy on the same path in the same pass and add deterministic regressions.

### External I/O and Durable Execution

- Every external-I/O boundary must enforce authorization before I/O, input validation, effective timeout/resource policy, bounded retry, idempotency key, provider-call telemetry, cancellation, and typed failure/partial outcomes. URL retrieval must authorize before DNS resolution, validate every redirect, and connect to the validated public IP (no DNS-rebinding into private networks).
- Bind retryable or durable work to the active run, workflow version, execution generation, corpus revision, step, and attempt; re-check active generation before external calls and before persistence so late or cancelled results never advance state or trigger another paid call. Any resume transitioning work to `running` must claim the visitor's execution slot atomically; disabled or missing providers return a typed blocked or reviewable state. Never rely on disabled UI controls for server enforcement.

## Local Commands and Tooling

- **Static guardrails (`pnpm lint`):** Runs Biome and repository checks (`check-file-lines.ts`, `check-imports.ts`, `check-execution-boundaries.ts`, `check-test-temp-roots.ts`, `check-design-tokens.ts`, `check-conversation-styles.ts`, and `no-current-definition-version-literal.grit`). Never weaken, bypass, or alter these rules or limits without explicit user approval.
- **Convex backend:** `pnpm convex:check` only typechecks the backend. `pnpm dev` or `pnpm convex:dev` owns the single local backend watcher; after backend edits, verify a watcher push and exercise the changed behavior. For an explicit manual push to a running local backend, use `pnpm convex:sync --url http://127.0.0.1:<port>` (never start a second `convex dev --once` or bypass duplicate-instance protection).
- **Check cadence:** Scope diagnostics to task files during implementation; run `pnpm docs:check` (and `pnpm design:check` for visual docs) on doc edits, avoid `pnpm run build` on routine doc changes, and reserve `pnpm check` (CI aggregate) for repository/CI requirements or transversal risk.
- **Impeccable:** Uses the dev-only root entry enabled by `?impeccable=1` (or `&impeccable=1`); start with `pnpm design:live` and stop with `pnpm design:live:stop`.

## Verification, Evaluation, and Handoff

### Testing and TDD

Follow the `tdd` skill for behavior changes, bug fixes, domain rules, workflow transitions, and refactors — writing deliberate, risk-calibrated tests rather than indiscriminate coverage:

- Choose the owning boundary (`convex-test` across real queries/mutations/schema or the React harness; narrow unit tests only for combinatorial pure logic in `convex/domain/` or `src/lib/`) with one representative case per validation guard or invariant and no redundant pass-through tests. Use `RED -> GREEN -> REFACTOR` for bugs and known contracts (recording the RED command and failure in the handoff), seam-first + 2–4 targeted falsification mutations for new multi-layer workflows, and characterization tests before refactors.
- Do not manufacture RED tests or redundant automated tests for pure copy, styling, presentation-only composition, or documentation changes; verify visual changes in the browser across desktop and mobile viewports and states, and add UI regression tests only when protecting a changed functional contract or a concrete recurring usability defect.
- Mock only external or nondeterministic boundaries; never copy production logic into tests, weaken assertions, or finish with `.skip`, `.only`, hidden failures, or flaky retries.
- **Local testing rules:** Keep all tests under `src/__tests__/` mirroring domain boundaries (never colocated); share repeated setup in fixtures/helpers and run `pnpm test:duplication [base-commit]`. Resolve active agent versions via `getAgentDefinition(id)` / `currentVersions` (never pin literal versions). Never use `convex-test` as a React subscription simulator — use the reference-routed Convex hook harness. Launcher tests must use the worktree's web fixture and test-owned port listeners.
- **CI and E2E boundaries:** Default and CI suites must never invoke paid or nondeterministic providers. Playwright E2E runs in GitHub Actions by default; run local E2E only when explicitly requested or needed for a reproduction CI cannot resolve. Browser scenarios must use local Convex, real anonymous sign-in, access-code admission, and internal seeding gated by `E2E_FIXTURES_ENABLED` (always removed at teardown). Protect concurrency, framing/research separation, source/passage integrity, appraisal decisions, revision freshness, recovery, and single-running-workflow enforcement.

### Evaluation and Reliability

- Group related reliability defects by shared contract with bounded exit criteria and a stable regression battery; judge execution integrity, semantic success, and partial outcomes separately.
- Never attribute a qualification, review, or live-run failure to the model before reading the decisive call's full reasoning, raw response, tool results, history, identifiers, and actual prompt; without that inspection, report the cause as not investigated (full procedure in [workbench-evaluation](.agents/skills/workbench-evaluation/SKILL.md#separate-harness-reliability-from-model-quality)).
- Never reuse a qualification, regression, or evaluation case as a teaching example in any skill or prompt; abstract real cases into neutral placeholders so evaluations still measure generalization.

### Completion and Handoff

Before reporting completion, run applicable checks and report in the handoff: user-visible or invariant-backed behavior delivered, files and boundaries changed (with reasons for reference doc updates), exact commands and results, cost or deployment impact, remaining gaps and uncertainties, and the next smallest coherent slice. Protected browser gates cannot be substituted with public renders or component tests; verify the admitted path across desktop/mobile, keyboard/focus, hover, reduced motion, reconnection, and console errors, or report the gate incomplete.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
