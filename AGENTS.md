# AGENTS.md

## Mission

Build the Agentic Resilience Workbench as a private prototype for Decoding Discontinuity that helps Raphaëlle d'Ornano and analysts investigate the economic position and architectural resilience of a US-listed technology company. The system accelerates research and structures judgment; the analyst remains the final authority.

Keep all code, schemas, fixtures, tests, UI copy, and documentation in English even when the user communicates in French, with each prose paragraph on one physical line. Preserve the [product invariants and scope](PRODUCT.md#capabilities-and-constraints) and [technical contract](context/TECH.md). Never present cached, seeded, or precomputed output as live, hide failures behind optimistic wording, or build speculative abstractions outside the active MVP.

## Skill Routing

Load and follow the matching project skill before starting work; do not rely on passive discovery:

| Task | Required skill |
| --- | --- |
| Planning, implementing, changing, or reviewing any UI screen, component, analyst copy, control, navigation, or styling (including small fixes) | Load and follow [workbench-frontend](.agents/skills/workbench-frontend/SKILL.md) |
| Building or evolving the shared agent harness, agent definitions, prompts, versions, tool schemas, business operations, or fixing execution defects | Load and follow [workbench-harness-development](.agents/skills/workbench-harness-development/SKILL.md) |
| Qualifying the harness or model paths, comparing models/prompts/retrieval (replays or paid runs), interpreting results, or diagnosing evidence/reasoning failures | Load and follow [workbench-evaluation](.agents/skills/workbench-evaluation/SKILL.md) |
| Proposing or changing domain terms, contracts, or schemas | Load and follow [domain-modeling](.agents/skills/domain-modeling/SKILL.md) |
| Planning requests (using native planning facilities; planning never authorizes code, schema, dependency, or environment edits) | Load and follow [planning](.agents/skills/planning/SKILL.md) |

Subsystem rules live in [src/AGENTS.md](src/AGENTS.md) (frontend technical invariants) and [convex/execution/AGENTS.md](convex/execution/AGENTS.md) (hot-path execution latency). Use `ai-sdk` for AI SDK integrations and `convex/_generated/ai/guidelines.md` for routine Convex API/schema/test rules.

## Document Authority and Required Reading

Read `PRODUCT.md` before product planning or implementation, `context/GLOSSARY.md` before changing domain terms or schemas, relevant sections of `context/TECH.md` before technical work, `DESIGN.md` for interface changes, `docs/ROADMAP.md` for delivery state and next work, and `context/PROJECT.md` only for deeper candidature context.

`pnpm docs:check` enforces [documentation-policy.json](documentation-policy.json) (first matching path wins; `excluded` is ignored; `retired` fails if recreated; links to gitignored paths fail).

- Keep each rule in its owning document and link rather than duplicating. If current references conflict, stop and identify the conflict. Never let history override current references or renew permissions.
- Update references in place only for approved durable changes or factual fixes; leave `PRODUCT.md` untouched for routine implementation or UI work. Never add chronological session, run, or campaign logs to `docs/ROADMAP.md`, `context/TECH.md`, or `DESIGN.md`.
- Material product or architecture changes, new ADRs under `docs/decisions/**` (frozen for routine/UI work), and new normative documents require explicit user approval and updating `documentation-policy.json`.
- When replacing a mechanism or contract, update affected references, add dated supersession notes to historical designs, and delete superseded code, tests, and fixtures in the same PR — Git history is the archive (never add `archive/` copies). For removed docs, cite `docs-checkpoint-2026-11-18:<original-path>` (or `git show c4f0d24:<original-path>`).

## Candidature Priority and Proportionality

Prioritize work in order: (1) make prepared economic analysis directly useful to analysts; (2) make evidence provenance, uncertainty, and human control credible; (3) accelerate routine research while preserving judgment; (4) make the demonstrated path reliable for the five-visitor prototype; (5) add breadth or secondary hardening only when required by a documented invariant, the next vertical slice, or measured risk.

The earliest useful demonstration path is a clearly labelled showcase dossier + genuinely live company resolution and source discovery + persisted progress and implemented human prerequisites. Implement the [question-led product workflow](PRODUCT.md#operating-context) through the [technical transition contract](context/TECH.md#implementation-transition); preserve existing authorization and checkpoints until their replacement is implemented and verified.

Group related reliability defects by shared contract with bounded exit criteria and a stable regression battery; judge execution integrity, semantic success, and partial outcomes separately. Never attribute a qualification, review, or live-run failure to the model before reading the decisive call's full reasoning, raw response, tool results, history, identifiers, and actual prompt; without that inspection, report the cause as not investigated (full procedure in [workbench-evaluation](.agents/skills/workbench-evaluation/SKILL.md#separate-harness-reliability-from-model-quality)).

## Implementation Discipline and Local Commands

Build the smallest runnable vertical slice that preserves invariants and follow `docs/ROADMAP.md` unless measured evidence justifies changing order. Before proposing to build a capability from scratch, research existing products, services, APIs, and open-source tools (sourced fit, cost, evidence rules) and compare reuse, integration, and build options.

Keep domain rules out of UI components, provider-specific types and model names out of domain records and workflow logic, and Convex as the state owner. Keep each decision, semantic status, presentation token, validation rule, and policy in one deep shared owner. Words such as `connect`, `integrate`, `refactor`, `reuse`, or `make real` never authorize a redesign, structural rewrite, or deletion of an established affordance; material product or visual changes require explicit user approval.

- Keep examples resilient to external drift: persist and test stable identity keys (such as SEC CIK) rather than mutable tickers, company names, provider availability, model IDs, or pricing.
- Keep one active supported version per agent definition in pre-production: bump the version on breaking changes (`definition_version_conflict` on older runs) and delete superseded definitions, prompts, predicates, skill packages, and dedicated tests in the same PR.
- `pnpm lint` runs Biome and repository guardrails (`check-file-lines.ts`, `check-imports.ts`, `check-execution-boundaries.ts`, `check-test-temp-roots.ts`, `check-design-tokens.ts`, `check-conversation-styles.ts`, and `no-current-definition-version-literal.grit`). Never weaken, bypass, or change these rules or limits without explicit user approval.
- `pnpm convex:check` only typechecks the backend. `pnpm dev` or `pnpm convex:dev` owns the single local backend watcher; after backend edits, verify a watcher push and exercise the changed behavior. For an explicit manual push to a running local backend, use `pnpm convex:sync --url http://127.0.0.1:<port>` (never start a second `convex dev --once` or bypass duplicate-instance protection).
- Scope checks to task files during implementation; run `pnpm docs:check` (and `pnpm design:check` for visual docs) on doc edits, avoid `pnpm run build` on routine doc changes, and reserve `pnpm check` (full CI aggregate) for repository/CI requirements or transversal risk.
- Impeccable uses the dev-only root entry enabled by `?impeccable=1` (or `&impeccable=1`); start with `pnpm design:live` and stop with `pnpm design:live:stop`.

## Resource Policy and Adaptive Execution

- Never invent token, payload, call-count, or wall-clock cutoffs to estimate adaptive mission completion. Keep legitimate tunable limits in one canonical config owner with documented kind, unit, scope, source, and exhaustion behavior; never substitute one quantity for another (such as item count for a Convex byte ceiling).
- Never cap authorized streaming LLM responses (`text/event-stream`) by cumulative wire bytes; reserve byte bounds for untrusted or buffered non-streaming responses while streaming stays governed by token capacity, cumulative budget, and timeout/inactivity/cancellation controls. Reuse native SDK compaction before adding a custom implementation.
- Before removing an existing limit, inspect the issues, tests, and traces that motivated it. When removing or fixing an unsupported limit at one boundary, audit every sibling transport or proxy on the same path in the same pass and add deterministic regressions.

### External I/O and Durable Execution
- Every external-I/O boundary must enforce authorization before I/O, input validation, effective timeout/resource policy, bounded retry, idempotency key, provider-call telemetry, cancellation, and typed failure/partial outcomes. URL retrieval must authorize before DNS resolution, validate every redirect, and connect to the validated public IP (no DNS-rebinding into private networks).
- Bind retryable or durable work to the active run, workflow version, execution generation, corpus revision, step, and attempt; re-check active generation before external calls and before persistence so late or cancelled results never advance state or trigger another paid call. Any resume transitioning work to `running` must claim the visitor's execution slot atomically; disabled/missing providers return a typed blocked or reviewable state. Never rely on disabled UI controls for server enforcement.

## Test-Driven Development and Verification

Apply TDD to every new or changed functional contract (business rules, data handling, authorization, persistence, workflow transitions, and custom interaction logic), using the `tdd` skill workflow when available:

- Write a failing test at the owning integration boundary (`convex-test` across real queries/mutations/schema or the React harness) before fixing bugs or implementing known contracts (`RED -> GREEN -> REFACTOR`); record the RED command and failure in the handoff. For new multi-layer workflows without an existing seam, build the real boundary first, cover every behavior and failure/rollback path (one representative case per guard, plus rounding/half-step boundaries for numeric/quota logic), and run 2–4 targeted temporary mutations to confirm falsifiability. For pure refactors, lock observed behavior in characterization tests first. Add narrow unit tests only for combinatorial pure logic in `convex/domain/` or `src/lib/`.
- Pure copy, styling, and documentation changes do not require manufactured RED tests; verify visual/presentation changes in the browser across desktop and mobile viewports and states, and add UI regression tests only for changed functional contracts or concrete recurring usability defects.
- Mock only external or nondeterministic boundaries; never copy production logic into tests, weaken assertions, or finish with `.skip`, `.only`, hidden failures, or flaky retries.
- **Local testing rules:** Keep all tests under `src/__tests__/` mirroring domain boundaries (never colocated); share repeated setup in fixtures/helpers and run `pnpm test:duplication [base-commit]`. Resolve active agent versions via `getAgentDefinition(id)` / `currentVersions` (never pin literal versions). Never use `convex-test` as a React subscription simulator — use the reference-routed Convex hook harness. Launcher tests must use the worktree's web fixture and test-owned port listeners.
- **CI and E2E boundaries:** Default and CI suites must never invoke paid or nondeterministic providers. Playwright E2E runs in GitHub Actions by default; run local E2E only when explicitly requested or needed for a reproduction CI cannot resolve. Browser scenarios must use local Convex, real anonymous sign-in, access-code admission, and internal seeding gated by `E2E_FIXTURES_ENABLED` (always removed at teardown). Protect concurrency, framing/research separation, source/passage integrity, appraisal decisions, revision freshness, recovery, and single-running-workflow enforcement.

Before reporting completion, run applicable checks and report in the handoff: user-visible/invariant behavior delivered, files/boundaries changed (with reasons for reference doc updates), exact commands and results, cost/deployment impact, remaining gaps/uncertainties, and the next smallest slice. Protected browser gates cannot be substituted with public renders or component tests; verify the admitted path across desktop/mobile, keyboard/focus, hover, reduced motion, reconnection, and console errors, or report the gate incomplete.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
