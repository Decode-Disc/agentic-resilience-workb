# Deployment configuration, admin settings and readiness warnings

Date: December 14, 2026. Status: accepted design; implementation and verification are not yet executed. The user accepted it on 2026-12-14. When it is implemented, the current technical obligations move to [TECH](../../context/TECH.md) and [.env.example](../../.env.example), and delivery state goes in [ROADMAP](../ROADMAP.md). This dated record keeps the evidence, the decision rationale and the handoff boundary. It authorizes preparing an implementation plan. It does not authorize production code, schema, dependency or data changes on its own.

## Destination and boundaries

The operator should never have to remember which deployment variables a capability needs:

- deployment variables hold only secrets and infrastructure;
- product budgets the operator may tune live in protected administration with safe code defaults;
- every other tunable is a code constant;
- the application states plainly which capability is ready or blocked, why, and what to do, before the operator discovers it by testing.

In scope:

- classifying every Convex-read variable;
- one admin-owned settings record for three budgets;
- deleting the three enable flags in favour of the existing global paid-work control;
- an admin configuration-state card;
- analyst-facing warnings where a needed capability is blocked;
- a non-blocking terminal summary at local start;
- migrating tests off deployment-variable stubs.

Out of scope:

- qualification campaign budgets, which campaign manifests keep owning;
- model configuration, already admin-owned;
- secret rotation;
- any hosted secret manager.

## Verified research foundation

These were observed on the merged `main` at `ef43aed7`.

**Variable inventory.** `convex/` reads 26 deployment variables, and [.env.example](../../.env.example) lists 30. They fall into four kinds:

- **Secrets:** `OPENROUTER_API_KEY`, `EXA_API_KEY`, `JWT_PRIVATE_KEY`/`JWKS`, `INVITATION_CODE_PEPPER`, `PREVIEW_SERVICE_SECRET` and the Cloudflare credentials.
- **Enable flags:** `WORKBENCH_AGENT_ENABLED` in [modelConfigurationCore.ts](../../convex/execution/modelConfigurationCore.ts), `SOURCES_MISSION_ENABLED` in [sources.ts](../../convex/domain/sources.ts), and `SOURCE_QUALIFICATION_ENABLED` in [resourceLimits.ts](../../convex/resourceLimits.ts).
- **Budgets and tunables:**
  - `SOURCES_MISSION_ENVELOPE` and `SOURCES_PREPARATION_WINDOW_MINUTES`, parsed in [sourcesStartSettings.ts](../../convex/sourcesStartSettings.ts);
  - `WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE`, parsed in [workbenchPublicContext.ts](../../convex/workbenchPublicContext.ts);
  - the preparation, candidate, recommendation and company-search limits, the preview cache TTL, and `SOURCE_RETRIEVAL_MODE`, all in [resourceLimits.ts](../../convex/resourceLimits.ts) and [resourcePolicy.ts](../../convex/resourcePolicy.ts).
- **Infrastructure and test controls:** URLs and `E2E_FIXTURES_ENABLED`.

**Admin-owned state already in the database.** The global paid-work switch lives in the `paidWorkControls` table and is changed through `adminOperations.setPaidWorkEnabled`. The model configuration is admin-managed as well.

**Silent failure mode.** A missing variable makes the owning operation refuse with a typed code, and no surface lists readiness. On 2026-12-14, a dossier's public searches were refused with `public_context_allowance_unavailable`. The cause was that `WORKBENCH_PUBLIC_CONTEXT_ALLOWANCE` had never been set on any local deployment. Framing copies that allowance onto the run only once, at initialization, in [framing.ts](../../convex/framing.ts). None of the 103 dossiers in the main deployment export had an allowance, because they were all test or evaluation dossiers whose budgets come from campaign lots.

**Observed variation.** The main and branch local deployments hold the same budget values as `.env.example`:

- envelope `maxNeeds` 4, initial searches 2, complement searches 1, acquisitions 6, controls 8;
- a 15-minute window;
- `lexical` retrieval.

The preparation and candidate limits are unset everywhere, so the code defaults already apply. All three enable flags are `true` wherever work happens. Only the browser and unit test harnesses impose different values, through [global-setup.ts](../../e2e/global-setup.ts) and `vi.stubEnv`. The qualification protocol also allow-lists `SOURCES_PREPARATION_WINDOW_MINUTES` and `SOURCES_MISSION_ENABLED` in [protocol.ts](../../scripts/evaluations/workbench-browser/protocol.ts).

**Governing rule.** [AGENTS](../../AGENTS.md#resource-policy-and-adaptive-execution) requires legitimate tunable limits to have one canonical owner and unsupported limits to be removed.

## Alternatives and decision

| Approach | Mechanism | When it wins | Failure condition | Disposition |
| --- | --- | --- | --- | --- |
| Remove knobs and add a readiness card | Code defaults for tunables without real variation. The global paid-work control is the only spend authority. Secrets stay in variables. One server module reports per-capability readiness for admin, analyst warnings and local start. | Values never varied in practice, and the operator wants nothing to remember. | Without further design, the operator could not tune a budget without a code change. | **Accepted**, extended by the user with admin-editable budgets |
| Move every budget and flag into admin settings | A database settings table for all tunables, plus the readiness card. | The operator changes many values often. | Builds a settings screen for values nobody changes. | **Partly accepted**: only the three budgets the user selected |
| Readiness card only | Keep every variable and only report readiness. | Smallest change. | The number of variables to manage stays the same. | Ruled out by the user |
| Launch-time check only | `pnpm dev` validates variables against a manifest. | Detects gaps before use. | The application never warns where the operator meets the failure. | Ruled out as the only mechanism. It is kept as a secondary terminal summary |

## Architecture and components

**Configuration ownership.**

- **Deployment variables:** only secrets and infrastructure (`OPENROUTER_API_KEY`, `EXA_API_KEY`, `JWT_PRIVATE_KEY`, `JWKS`, `INVITATION_*`, `PREVIEW_SERVICE_*`, the Cloudflare credentials, `SEC_USER_AGENT`, `SITE_URL`), plus `E2E_FIXTURES_ENABLED` for tests.
- **Admin settings:** one database record with an audit of the last change (who changed it, the reason and when). Each value has a code default and is validated with the existing bounds in [resourcePolicy.ts](../../convex/resourcePolicy.ts). It holds exactly three budgets:
  - the public context budget per dossier (searches and readings), default 5 and 5;
  - the Sources envelope, default 4/2/1/6/8;
  - the Sources preparation window, default 15 minutes.
- **Code constants:** the preparation work and incident limits, candidate and recommendation limits, company search limit, preview cache TTL and retrieval mode. Their variables are deleted.
- **Enable flags:** the three flags are deleted. A capability is enabled when the paid-work control is on and its required secret is present.

**Settings resolution.** One server module returns the effective settings, using the admin value when present and the code default otherwise. It replaces the scattered `process.env` reads in `configuredPublicContextAllowance`, `SOURCES_START_SETTINGS` and `resourceLimits`. Dossiers keep freezing their budgets when they are created or started, so an admin change applies to new dossiers only. Qualification preflight and campaigns read the same effective settings. Tests inject settings through the same record, not deployment variables.

**Readiness.** One server query evaluates each capability: the Workbench agent, public context search, the Sources mission, documentary qualification and source previews. For each it returns a status, a plain cause (for example a missing Exa key or paid work turned off) and the next action. Each surface uses it differently:

- the admin overview shows it as a configuration-state card next to the paid-work control, with variable names only as secondary detail;
- Start and the dossier show an analyst-safe warning when a capability the dossier needs is blocked;
- typed `*_unavailable` operation refusals map to actionable copy instead of silent failure;
- `pnpm dev` prints the same summary without blocking start.

## Remaining uncertainties for the implementation plan

- The order in which tests move from `vi.stubEnv` and browser global setup to injected settings.
- The exact admin interaction for editing the three budgets: one form or per-setting dialogs, following [DESIGN](../../DESIGN.md).
- How `SOURCES_MISSION_ENABLED` and `SOURCES_PREPARATION_WINDOW_MINUTES` leave the qualification protocol allow-list without weakening campaign preflight.
- The updates to `context/TECH.md`, including the Sources activation sentence that names the three variables today, and to `.env.example`.
