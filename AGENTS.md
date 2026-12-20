# AGENTS.md

## Mission

Build the Agentic Resilience Workbench as a useful contribution in an unsolicited application to join Decoding Discontinuity. The private prototype helps Raphaëlle d'Ornano and analysts investigate the economic position and architectural resilience of a US-listed technology company through a relevant activity or workflow.

This is not a generic AI chat application, an autonomous investment analyst, or a reproduction of Decoding Discontinuity's proprietary methodology. The system accelerates research and structures judgment; the analyst remains the final authority.

Make the economic question, useful interpretation and inspectable evidence immediately understandable. The author's credibility follows from usefulness to Raphaëlle and her analysts. Work that does not improve that usefulness or preserve its integrity must not delay the prototype.

## Document Authority and Required Reading

Read `PRODUCT.md` before product planning or implementation, `context/GLOSSARY.md` (and apply [domain-modeling](.agents/skills/domain-modeling/SKILL.md)) before proposing or changing domain terms, contracts, or schemas, relevant sections of `context/TECH.md` before technical work, and `DESIGN.md` for interface changes. Use `docs/ROADMAP.md` for delivery state and next work; consult `context/PROJECT.md` only for deeper context about the candidature purpose.

`pnpm docs:check` reads [the documentation registry](documentation-policy.json) in order: the first matching path applies (`*`: one path segment; `**`: descendants). Word warnings are advisory; never discard requirements to meet them. `excluded` paths are ignored by the checker; `retired` paths cause `pnpm docs:check` to fail if recreated, and links targeting gitignored paths are rejected.

- Keep each rule in its listed owner; link to it rather than duplicating its contract. Consult history for rationale or evidence, never to override current references or renew execution permissions. If current references conflict, stop and identify the conflict.
- Update a reference only for an approved durable change or to correct inaccurate or incomplete information; leave `PRODUCT.md` untouched for routine implementation or UI work. Identify the affected statement and owner, then revise the passage in place. Keep `docs/ROADMAP.md`, `context/TECH.md`, and `DESIGN.md` at current capability, contract, and component level; never add chronological session, run, or campaign logs to them.
- Material product or architecture changes require an explicit user decision and an update to the owning reference. ADRs in `docs/decisions/**` are frozen for routine or UI changes; create one only on explicit user request for a hard-to-reverse architectural decision, with current obligations in their reference owner. New normative documents require an explicit user decision on ownership and an update to the documentation registry.
- When an approved change replaces a mechanism or contract, search references and historical designs for descriptions of the old behavior. Date affected status summaries and distinguish delivered mechanisms, pending business integration and unverified quality. Preserve original decisions and evidence; add dated supersession notes linking to the current owner. Complete this consistency check before reporting delivery.
- With no hosted deployment, replacement also deletes the superseded code, dedicated tests and fixtures in the same PR: Git history is the archive, so never add `archive/` copies to the working tree. Keeping historical versions frozen in code is reserved for hosted deployments with in-flight missions pinned to them.
- Keep status concise and include each document-specific limitation only where it affects interpretation or the next decision. Apply authority and authorization rules while working; do not reproduce them as boilerplate, lists of unchanged references or generic prohibited actions.
- Review documentation changes for necessity, ownership, duplication and stale or contradictory text; keep this review in the handoff. Never link tracked documentation to gitignored paths (such as `.implementation-plans/**`). For removed documents, cite `docs-checkpoint-2026-11-18:<original-path>` (or `git show c4f0d24:<original-path>` for pre-checkpoint history) and distinguish local-only evidence from preserved content.

## Working Principles

- Keep the application, source code, schemas, fixtures, tests, UI copy, and documentation in English, even if the user communicates in French. Keep documents self-contained and each prose paragraph on one physical line.
- Prefer the smallest coherent implementation that proves the product thesis; never build speculative abstractions, theatrical agent swarms, or features outside the MVP.
- Use `ai-sdk` for AI SDK integrations and relevant Convex skills for backend logic and schemas.
- For frontend planning, implementation, and review, apply [workbench-frontend](.agents/skills/workbench-frontend/SKILL.md). It selects the relevant UI/UX specialist procedures. Preserve any specialist workflow explicitly requested by the user.
- When creating or revising skills, keep loaded instructions focused on task-specific decisions, methods and checks of the result. Omit repeated repository reading lists, authority rules and generic permission reminders. Keep skill-maintenance and skill-evaluation instructions in supporting resources unless maintaining or evaluating skills is the workflow itself. Before saving, remove passages that add no operational guidance beyond instructions already in force; preserve specific prerequisites, exceptions and approval boundaries.
- Skill examples teach a reusable pattern, not a recorded case. Abstract any real case into neutral placeholders before saving it, keep examples shorter than the instructions they illustrate, and never reuse a qualification, regression or evaluation case as an example; a test drawn from a teaching example no longer measures generalization.

## Candidature Priority and Proportionality

Prioritize work in this order:

1. make the prepared economic analysis directly useful to Raphaëlle and her analysts;
2. make evidence provenance, uncertainty, and human control credible;
3. let the system prepare routine research so analyst attention remains available for judgment, measuring acceleration before claiming it;
4. make the demonstrated path reliable enough for the five-visitor prototype;
5. add breadth, secondary integrations, and hardening only when required by a documented invariant, the next vertical slice, or measured risk.

Every proposed task must improve the first-minute demonstration, protect evidence integrity or analyst authority, enable the next honest end-to-end slice, or mitigate a concrete risk created by the exposed prototype. If it does none of these, it must not delay the candidature.

Reliability work must preserve delivery momentum: group related defects by their shared contract, define a bounded correction batch and its exit criteria, and keep a stable regression battery across qualifications. Judge execution integrity, semantic task success and explicit partial outcomes separately. Passing examples do not establish general model reliability. Material state, authority, evidence or provenance failures block acceptance of the affected capability; they do not suspend independent roadmap work. Accurate stylistic imperfections do not justify open-ended prompt tuning or successive paid batches. Record remaining limits and the capability-specific decision before starting another iteration.

Never attribute a qualification, review or live-run failure to the model, even in a side observation or an invalid-output count, before reading the decisive call's full reasoning and raw response and identifying what in its entire input makes that reasoning rational: tool results, history, identifiers and the output format actually present in the prompt. A correct state field does not prove a coherent context. Without that inspection, report the cause as not investigated. The [evaluation method](.agents/skills/workbench-evaluation/SKILL.md#separate-harness-reliability-from-model-quality) owns the attribution procedure.

The earliest useful demonstration path is:

```text
Curated, clearly labelled showcase dossier
+
Genuinely live company resolution and source discovery
+
Persisted progress and the human prerequisites of the implemented path
```

Later stages remain required for the completed MVP, but must not prevent earlier slices from being runnable and demonstrable. This proportionality rule never permits fake progress, client-side bypasses, weakened evidence integrity, or deferred controls required by an exposed feature.

Implement the [question-led product workflow](PRODUCT.md#operating-context) through the [technical transition contract](context/TECH.md#implementation-transition). Preserve existing dossier authorization and checkpoints until their replacement is implemented and verified. Accepted target autonomy is not permission to bypass a runtime guard. Detailed agent missions and operation rules belong in the technical contract, not another framework or a duplicate tool implementation.

## Product Contract

Preserve the [product invariants and scope](PRODUCT.md#capabilities-and-constraints). They define analytical authority, human decisions and demonstration integrity. The [technical contract](context/TECH.md) defines their enforcement. Neither implementation convenience nor a historical plan permits weakening them.

## Implementation Discipline

Build the smallest runnable vertical slice that preserves the relevant invariants. Introduce domain concepts when observable behavior requires them rather than scaffolding unused abstractions. Follow the implementation sequence in `docs/ROADMAP.md` unless measured evidence justifies a change.

Never propose building a capability from scratch before researching how existing products, services, APIs and open-source tools already solve it. Start research, design or planning of a new capability with sourced findings on what works elsewhere, how it is exposed, its cost and its fit with the evidence rules, then compare reuse, integration and build options before designing.

Keep domain rules out of UI components. Keep provider-specific types and model names out of domain records and workflow business logic. Convex remains the state owner.

Words such as `connect`, `integrate`, `refactor`, `reuse`, or `make real` do not authorize a redesign, structural rewrite, deletion of an affordance, or replacement of an established interaction. Material product or visual changes require an explicit user decision.

### Coding Rules

- Use the established package manager and lockfile. Do not change dependencies without verifying the exact package/version and following the dependency-installation skill. Preserve strict TypeScript, validate trust boundaries and avoid `any`.
- Every maintained JavaScript or TypeScript file has at most 2,500 physical lines; the limit is inclusive, so 2,500 passes and 2,501 fails. Blank lines, comments and an unterminated final line count; generated output, vendored skill implementations, frozen workflow evidence, archives and ignored paths are excluded, with no other exemptions. `node --experimental-strip-types scripts/check-file-lines.ts` enforces this rule from `pnpm lint` and the CI Quality job. Split oversized files by responsibility. Obtain explicit user approval before changing or removing this rule, including its limit, line counting rules, exclusions, and enforcement in local lint and CI. Do not add suppressions or bypasses to complete another task.
- Do not turn an implementation assumption into a test or documented product requirement. If a requirement is ambiguous, surface the decision before encoding it.
- Keep examples resilient to external drift. Persist and test stable identity keys such as SEC CIK; treat ticker, company name, provider availability, model identifiers, pricing, and returned metadata as mutable unless a deterministic fixture owns the value.
- Use the smallest relevant check during implementation and scope diagnostics to task files. After behavior stabilizes, format once and run the applicable lint, typecheck and test checks. Run project-wide checks only for a repository/CI requirement or a transversal risk, stating the reason first. `pnpm check` is the CI aggregate; documentation and standalone tooling changes use the relevant focused checks instead of rebuilding the application.
- Documentation-only edits need link, structure and consistency checks, not a manufactured failing test. Run `pnpm docs:check`, and `pnpm design:check` when visual documentation is touched. The documentation checker validates locations, links and heading anchors; review meaning and requirement preservation separately. Tooling/configuration requires executable before-and-after validation; generated outputs are verified through their owner rather than edited independently.
- Do not run `pnpm run build` for each change. Use a build after substantial application changes, not routine documentation edits.
- Keep one active supported version per agent definition in pre-production: bump the version on breaking changes so stored records refuse execution with `definition_version_conflict` while remaining readable, but delete superseded definitions, prompts, predicates, skill packages and their dedicated tests in the same PR. Do not preserve retired code under `archive/` or in compatibility paths; Git history is the archive.
- A plain Convex module (one exporting no registered query, mutation or action) must not export a const whose value or declared type derives from `internal.*`: generated `fullApi` includes every module's type, and such an export closes a type cycle that hangs `tsc`. Keep internal references inside function bodies or with their single consumer; explicitly typed operation objects whose annotation does not mention `internal` remain allowed. `node --experimental-strip-types scripts/check-execution-boundaries.ts` enforces this rule through `pnpm lint`.

`pnpm convex:check` only typechecks the backend. Keep validation independent from synchronization. `pnpm dev` or `pnpm convex:dev` owns the local backend lifecycle; use one development watcher and preserve its running service. After editing backend code, verify a successful watcher push after the edit and exercise the changed behavior through the relevant authorized check. A listening port or an unchanged function signature alone does not prove that the latest implementation was applied.

For an explicitly intended manual push to an already running local backend, use `pnpm convex:sync --url http://127.0.0.1:<port>`. It requires matching project configuration and running instance identity before calling the installed publisher, preserves project environment files, and never starts or stops a backend. It may regenerate Convex types and update backend functions, schema and indexes. It is not part of routine validation or CI. Do not replace it with a second `convex dev --once`, silently select another port or deployment, or bypass the native duplicate-instance protection.

Impeccable uses the permanent development-only root entry, enabled per page load by `?impeccable=1` (or `&impeccable=1` when other parameters exist). Start its helper with `pnpm design:live` and stop it with `pnpm design:live:stop`;

### Centralization and Shared Ownership

- Decisions, semantic status, presentation tokens, validation, and policy must each have a single owner. When a concept appears on multiple surfaces, expose it through a focused shared helper, hook, or domain module at the owning boundary; never duplicate mapping or conditional logic.
- Keep shared modules deep: expose the smallest useful API, retain implementation details internally, and make exceptional behavior opt-in with sensible defaults.

### Resource Policy and Adaptive Execution

- Do not estimate adaptive mission completion by inventing token, payload, call-count or wall-clock cutoffs. Use the approved cumulative resource envelope, actual model/provider/platform constraints and evidenced safety requirements.
- Keep legitimate tunable application limits in one canonical configuration owner. Callers must consume named policies or derive effective values from them, not introduce duplicated literals, shadow limits or independent defaults. Provider capabilities and immutable execution grants remain authoritative inputs; changing defaults must not enlarge existing authority.
- For every limit, identify its kind (platform/physical constraint, execution/resource budget, or domain/anti-runaway bound), purpose, scope, unit, source and exhaustion behavior. Bytes, tokens, domain item counts, context capacity, connection timeouts, inactivity detection, generation deadlines, leases and mission deadlines are different quantities. Never substitute one for another (for example, never rely on a domain item count to guarantee a Convex byte ceiling).
- Never cap authorized streaming LLM responses (`text/event-stream`) by cumulative wire bytes: SSE framing and reasoning deltas are not a proxy for output tokens, cost or completion. Reserve byte bounds for untrusted or buffered non-streaming responses (captures, HTML/PDF, metadata/catalogue JSON, non-SSE error bodies), while streaming generation stays governed by model token capacity, cumulative budget authority and timeout/inactivity/cancellation controls.
- Reuse native SDK context, capacity and compaction mechanisms before adding another implementation. Any override must have a demonstrated need and preserve accounting for every resulting provider call.
- Centralization does not make a limit legitimate. Remove unsupported constraints rather than merely moving arbitrary numbers into configuration. Before concluding that an existing limit is arbitrary or removing it, inspect the issues, tests and recorded traces that motivated or triggered it: missing documentation proves a documentation gap, not that the underlying risk or product constraint is absent.
- Whenever an unsupported limit is removed or corrected at one boundary, audit every sibling transport or proxy on the same data or inference path in the same pass—either remove the sibling cutoff together or record the concrete technical reason it must remain.
- Repeated premature stops require tracing the complete policy path through configuration, overrides, SDK, transport, leases and settlement. Correct the shared mechanism instead of increasing one threshold, lowering reasoning, tuning prompts or repeating paid runs.
- Protect this policy with deterministic regressions: valid work must continue within authorized capacity beyond previously mistaken cutoffs, while genuine budget exhaustion, cancellation, stalled I/O and stale execution remain safely enforced.

### Planning

- For planning requests, apply [planning](.agents/skills/planning/SKILL.md) using the harness's native planning facilities. Use `writing-plans` only when explicitly requested, as the detailed alternative.
- Planning and implementation are separate authorizations. A request to diagnose, brainstorm, review, or revise a plan does not authorize production code, dependency, schema, environment, deployment, or data changes.

### Existing-Surface Preservation

- Existing user-authored UI is the baseline, not disposable scaffolding. Add the required behavior behind or within it. Do not replace a page, shell, navigation pattern, composer, card composition, or motion language merely because a simpler implementation is available.
- Preserve established layout hierarchy, responsive behavior, visual primitives, interaction states, keyboard behavior, motion, and loading silhouettes. For changed user-facing surfaces, capture a pre-change browser baseline and verify the same surface after the change at desktop and mobile sizes.
- Do not remove a useful affordance because one possible transport is outside the MVP. Separate the supported intent from the unsupported mechanism. For example, public HTTPS references remain valid even though local file upload is excluded.
- Shared UI primitives remain neutral and configurable. A stacking, sizing, copy, motion, or styling requirement belonging to one consumer must be applied by that consumer unless the behavior is a documented shared contract. Never introduce a global primitive default solely to repair one screen.
- A skeleton must preserve the geometry and semantic regions of the loaded component. Rendering a generic rectangle for a distinctive card, matrix, or review surface is not an acceptable loading state.
- Secondary list filters may use `AnimatedListFilter` only after accessible popup semantics, keyboard/focus handling, Escape/outside-click behavior, reduced-motion support and focused tests are established. Keep responsive rail sizing in its existing single component-owned configuration.

### External I/O and Durable Execution

- Every external-I/O boundary must specify authorization before I/O, validation, the effective resource and timeout policy with its owning source, bounded retry, idempotency key, provider-call telemetry, cancellation behavior, and the typed outcome for missing configuration or partial failure. Reuse the [resource policy](#resource-policy-and-adaptive-execution); this does not require a new independent cap or timeout at each boundary.
- For URL retrieval, require authorization before DNS resolution, validation of every redirect, and connection to the public address that was validated so a later DNS resolution cannot redirect the request into a private network.
- For retryable or durable work, bind each attempt to the active run, workflow version, execution generation, corpus revision, step, and attempt. Check the active generation before the external call and again before persistence; late or cancelled results cannot advance state or trigger another paid call.
- Any resume that can make work `running` must claim the visitor's execution slot atomically. Provider absence or disabled paid work is an explicit typed blocked or reviewable state, never a silent empty success.

Protect every exposed server operation with the authorization, validation, idempotency, resource, and security controls appropriate to that operation. Never rely on disabled UI controls for enforcement.

## Frontend Standards

These rules govern the React + TanStack Start + Convex + shadcn/ui (`base-luma` style, `hugeicons` library) layer of the prototype. They are enforced by Biome where the rule is statically detectable; the rest is review-time.

### Analyst Experience Direction

- The current interface does not yet meet the intended standard for restraint, ergonomics or ease of learning. Within authorized UX changes, progressively make the workflow calmer, easier to understand and less demanding of the analyst's attention.
- Use clear defaults, progressive disclosure and an obvious next action. Keep secondary detail accessible without making it compete with the current task. Each control, confirmation or review step must serve an analyst decision or a documented invariant.
- Let the system prepare and organize work proactively, resolve routine steps autonomously within the evidence rules, and advance work that does not require analyst judgment. Do not make the analyst coordinate internal execution or confirm every internal step.
- Apply the [product's judgment boundaries](PRODUCT.md#assessment-and-review): grouped appraisal review and targeted material exceptions, with final analyst authority. Keep routine preparation system-owned and detailed inspection optional. Preserve the implemented checkpoints during transition and retain individually traceable decisions within grouped actions.

### User-facing product copy

- Technical requirements, implementation plans, ADRs, and backend terminology are internal product truth, not ready-made interface copy. Translate them into the minimum information the user needs to understand what happened, why it matters, and what to do next.
- Public and analyst-facing surfaces must never render raw exceptions, request IDs, server function names, internal enum or event keys, environment-variable names, provider error codes, invitation-pool details, anonymous-session mechanics, or deployment instructions.
- Translate persisted workflow and provider state at the presentation boundary. Keep the domain value as the source of truth, but render an audience-appropriate label, consequence, and next action.
- Operational terminology and diagnostic detail are permitted only inside explicitly protected administration surfaces. Even there, lead with a readable status and present raw technical detail secondarily.
- Preserve user-relevant integrity disclosures such as `illustrative`, `showcase`, or `not live`. These labels protect the audience and are not implementation leakage.
- Tests for new or changed analyst-facing states must verify both the intended actionable copy and the absence of raw backend or workflow details.

### Key principles

- **Design system continuity:** Follow `DESIGN.md` for visual rules and style ownership. Reuse the existing shared primitives and component variants.
- **Navigation & URLs:** Never use hardcoded URLs. Route through TanStack Router's typed navigation (`<Link>`, `useNavigate`, `redirect`) and Convex HttpApi routes.
- **Type Safety (single source of truth):** Never manually define TypeScript interfaces or DTOs for Convex data. Use generated Convex types from `@convex/_generated/api` and `@convex/_generated/dataModel`.
- **Domain logic boundary:** Keep domain rules, claim classification, and evidence policy out of React UI components and TanStack Start server functions. Convex remains the state and policy owner.

### Import paths

- **`@/` alias is mandatory for any cross-directory import.** `../` and deeper relative parent paths are strictly prohibited in application source code. This is enforced by Biome (`style.noRestrictedImports`) and validated on dynamic imports by `scripts/check-imports.ts`.
- Same-directory `./` imports are acceptable (e.g., `import Foo from './foo'`).
- For `convex/` modules imported from `src/`, use `@convex/...` (configured in `tsconfig.json` and `vite.config.ts` `resolve.tsconfigPaths`).
- `import.meta.glob` patterns must start with `/` (project-root absolute) or `./` (relative). Vite's glob plugin does not honor aliases. `import.meta.glob('@convex/*.ts')` will fail at build time with a cryptic error. Enforced by `scripts/check-imports.ts`.
- TS-to-TS imports must not use `.js` extensions unless a real `.js` runtime sibling exists (e.g., a `.d.ts` + `.js` paired shim). Enforced by `scripts/check-imports.ts`.
- Examples:
  - ❌ `import { X } from '../../types/ui'`
  - ✅ `import type { X } from '@/types/ui'`
  - ❌ `import schema from '../../convex/schema'`
  - ✅ `import schema from '@convex/schema'`
  - ❌ `import.meta.glob('@convex/**/*.ts')`
  - ✅ `import.meta.glob('/convex/**/*.ts')`

### React 19 & TanStack Start Critical Standards

- **React 19 conventions:** Pass `ref` directly as a prop; ref callbacks must return `undefined` or a cleanup function. Do not use `defaultProps`, `propTypes`, or `forwardRef`.
- **Data fetching & mutations:** Use Convex React hooks (`useQuery`, `useMutation`, `useAction`, `usePaginatedQuery`) wired through `@convex-dev/react-query` where cache integration is needed. Never bypass Convex with ad-hoc HTTP `fetch()` calls (see `convex/http.ts` for narrow HTTP transport exceptions).
- **Optimistic state:** Use Convex's built-in `optimisticUpdate` or `@tanstack/react-query` mutations for non-Convex effects. Never hand-roll optimistic state for Convex-owned data.
- **Server functions:** Reserve TanStack Start `createServerFn` for pure SSR/edge concerns (auth context, redirects). Evidence policy, claim classification, and workflow logic belong strictly in Convex.
- **Route files must export ONLY `Route`:** TanStack Router code-splits each route file into its own chunk. Any non-type export beyond `export const Route` breaks code-splitting and triggers bundle bloat warnings. Sibling components must live in a separate file (e.g. `start-route-component.tsx`). Enforced by `scripts/check-imports.ts`.

### Icons & Notifications

- **Icons:** Always render icons through `@/components/icon` (`<Icon iconNode={...} />`). Prefer Hugeicons (`@hugeicons/core-free-icons`); use Lucide (`lucide-react`) only when a Hugeicons equivalent does not exist. Do not import `HugeiconsIcon` or `LucideIcon` directly in feature components, and do not mix icon sets in the same component.
- **Toasts:** The global `Toaster` is mounted in the root layout via Sonner (`@/components/ui/sonner`). Trigger toasts imperatively via `toast.success` (completed user actions), `toast.error` (non-field failures), or `toast.warning` (recoverable conditions).
- **Field-level validation:** Never toast field-level validation errors; parse Convex mutation errors and render them inline next to the input.

### Loading, Empty, and Error States

- Every async region must expose explicit loading (geometry-preserving skeleton), empty (`Empty` component), and actionable error states.
- Use `LoadErrorAlert` (`@/components/ui/load-error-alert`) for analyst-safe recoverable alerts, and `LoadErrorBoundary` (`@/components/load-error-boundary`) narrowly around query-owning subtrees. Form drafts and interactive controls must stay above the boundary so retries preserve analyst inputs.
- Preserve the product's [uncertainty and assessment rules](PRODUCT.md#assessment-and-review); never collapse an insufficient evidence base into a confident layout.
- Use shared shadcn chart primitives and Recharts directly; do not wrap them in bespoke chart abstractions. Never use `<Input type="date" />` or `<Input type="datetime-local" />` — use the shared date picker built on shadcn primitives.

## Test-Driven Development

Apply TDD to new or changed functional contracts: business rules, data handling, authorization, persistence, workflow transitions and custom interaction logic. Classify changes by their observable effects, not by whether they live in frontend or backend files.

- Follow the `tdd` skill workflow for Convex functions, domain projections, state transitions, and interactive workbench logic. Start at the integration boundary (`convex-test` across real Convex queries/mutations/schema or rendered component workflows asserting complete state and output); add narrow unit tests only for combinatorial pure functions in `convex/domain/` or `src/lib/`. Use `RED -> GREEN -> REFACTOR` for bug fixes, domain rules and known contracts; for new multi-layer workflows without an existing seam, establish the real boundary first, cover every distinct behavior and failure/rollback path with one representative case per validation guard (including independently derived rounding/half-step boundaries for numeric or quota logic), and run 2–4 targeted temporary mutations/reverts to verify falsifiability; for pure refactors, lock observed behavior in characterization tests first.
- Pure copy, styling, and documentation changes do not require new tests; run the smallest executable check that verifies the touched surface.
- For presentation-only changes (spacing, alignment, typography, colors, borders, icon placement or copy without a change in meaning) and composition of established UI primitives that preserves functional contracts, browser verification of the affected surface is the default. Check the relevant viewport sizes and states. Do not add automated tests, manufacture a RED step or request a TDD exception merely for these changes.
- Do not write tests that freeze incidental CSS classes or pixel values, or repeat behavior already covered by a shared primitive or library. Add a focused UI regression test only when it protects a changed functional contract or a concrete recurring or materially harmful usability defect, and its value justifies its maintenance cost. Assert the user-visible failure rather than styling choices. Changes to validation, saved decisions, selection/navigation rules, async transitions and custom keyboard/focus behavior still require functional coverage; browser inspection does not replace their TDD. Do not replay unrelated admission, reconnection or provider journeys for a cosmetic change.
- For test-first functional changes, observe the intended failure through the real public boundary before implementing and record the RED command and failure in the handoff; for seam-first workflows, record the targeted falsification checks observed failing before restoration. Do not copy production logic into tests or weaken assertions to obtain green. Mock only nondeterministic or external boundaries; a mocked call count alone does not establish a domain outcome.
- When writing or reviewing a test, reuse an existing fixture or helper for shared prerequisites. Share repeated setup or interactions when the same workflow change would require the same edit in several tests. Keep actions and assertions explicit when the scenario verifies their intermediate behavior. Pull requests report newly repeated test blocks for review. Run `pnpm test:duplication [base-commit]` locally to compare the working tree, including new files, with the base commit (default `HEAD`).
- Tests must create temporary files only under `tmpdir()`/`os.tmpdir()`, which each test run owns as one removable `agentic-resilience-workbench-test-` root (`src/__tests__/setup/test-temp-root.ts`); `scripts/check-test-temp-roots.ts` in `pnpm lint` fails literal or constant-folded system temp paths, `TMPDIR`/`TEMP`/`TMP` reads or reassignments in test code, `mkdtemp` bases that do not come from `tmpdir()` through bindings of the same file, and test scripts that force those variables.
- Never assert or pin the current agent definition version as a literal: a version bump must not require editing unrelated tests. Resolve the active definition with `getAgentDefinition(id)`, pass a version only when it comes from a stored record or deliberately differs from `currentVersions` to test refusal, and compare stored version stamps with `currentVersions`. `tools/biome/no-current-definition-version-literal.grit` enforces the direct forms through `pnpm lint`; versions read from stored records and table-driven expectations still require review.
- Never complete work with `.skip`, `.only`, hidden failures, unexplained warnings, or flaky retries.
- Keep all test files under `src/__tests__/` mirroring domain boundaries (`components/`, `routes/`, `config/`, `design-system/`, `convex/<domain>/`). Shared harness setup belongs in `src/__tests__/setup/`. Never colocate test files with production source.
- Pure Convex functions are tested under `src/__tests__/convex/<domain>/` using `convexTest`. Do not test Convex logic through the React layer.
- Do not use `convex-test` as a React subscription simulator. React integration tests use the shared reference-routed Convex hook harness (routing generated function references to stable snapshots and explicit handlers, never by hook call order, with a real module import so isolated helpers cannot conceal a broken consumer).
- Add JSDoc comments to any shared component, hook, or utility whose intent is not immediately obvious.

### Browser & End-to-End Boundaries

- Select the smallest verification layers required by the changed contract: `convex-test` for authorization/persistence/transitions, the React harness for rendering/wiring, and Playwright against the local backend for real subscriptions, protected checkpoints, and reconnection. A task does not automatically require all three layers.
- Local launcher tests that start a web process must use the worktree’s web fixture, including when testing a startup timeout. Simulate an unready listener on the fixture’s assigned port. Exercise an occupied port with a listener owned by the test so the result is independent of running developer services.
- Default and CI suites must never invoke paid or nondeterministic external providers. Automated Playwright suites (component interactions and application E2E, six isolated runners with two workers each — two component shards and four round-robin application shards using the Chromium headless shell, disposable loopback Convex deployments, credential-bearing artifacts excluded) run in GitHub Actions by default on PRs and pushes to `main`. Keep local runs focused on deterministic tests and changed-file diagnostics; run local E2E only when explicitly requested or needed for a reproduction CI cannot resolve (stating the reason and smallest scenario). This does not replace required desktop/mobile visual inspection for UI changes, and CI browser validation stays pending until a completed successful run on the relevant revision.
- Browser scenarios must use local Convex only, real anonymous sign-in, and access-code admission. Seed and inspect state exclusively via internal functions gated by `E2E_FIXTURES_ENABLED` (deriving ownership from a claimed invitation slot, bounded read-only inspection, deterministic idempotent keys, reusing production authorization-sensitive operations) and enforce loopback + fixture-flag checks on evaluation fixtures. Remove `E2E_FIXTURES_ENABLED` at teardown; leaving it enabled makes verification incomplete. No cloud deployment, public fixture endpoint, CLI identity impersonation, client-side access bypass, or manually edited generated Convex type is permitted.
- Coverage must protect concurrent quota reservations and access attempts, framing and research-start separation, delegated selection authority, source and passage integrity, assertion admission and question-specific uses, grouped appraisal decisions, revision freshness, rejected-use exclusion, mission completion, synthesis coherence and outcomes, analyst history, partial failures, recovery, and one-running-workflow enforcement (preserving legacy corpus/dimension-decision regressions where still used). Reserve live experiments for explicit bounded authorization.

## Demo Integrity and Human Authority

Never present cached, seeded, or precomputed output as live. Label showcase and fixture data clearly. Persisted stages may be shown, but not hidden chain-of-thought or theatrical agent activity.

The analyst must be able to inspect evidence, uncertainty, counter-evidence, proposed conclusions, decisions, and overrides. A polished landing page or one successful model response does not constitute completion.

## Completion and Communication

Use the [product acceptance criteria](PRODUCT.md#mvp-acceptance) as the MVP checklist and the roadmap as its delivery record. Before declaring a meaningful implementation complete, run the applicable verification above and report:

- what user-visible or invariant-backed behavior now works;
- files and architectural boundaries changed, including the reason for each reference-document update;
- exact verification commands and results;
- cost or deployment implications;
- assumptions, remaining gaps, and blocked uncertainties;
- the next smallest coherent slice.

Keep routine implementation details, test counts and verification steps in the handoff. Create reports only for durable verification evidence; do not create another report, checklist or index merely to narrate the task, record its documentation review or explain an existing document.

Critical browser gates for protected workflows cannot be substituted with a public page render or component test: verify the intended role and admitted session across desktop/mobile states, keyboard/focus, relevant hover interactions, reduced motion where animation changes, reconnection when access is durable, and console errors, or report the gate as incomplete.

Do not hide failing checks, unsupported provider behavior, incomplete security controls, or mocked integrations behind optimistic wording.

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->
