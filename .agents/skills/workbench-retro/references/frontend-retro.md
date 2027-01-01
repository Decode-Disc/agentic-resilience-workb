# Frontend Retro Guide (`workbench-frontend`)

Load this reference only after the user selects the **Frontend** route in [SKILL.md](../SKILL.md).

## Target Surface

The editing target is `.agents/skills/workbench-frontend/` ([SKILL.md](../../workbench-frontend/SKILL.md), its current `references/` files, and `evals/evals.json`). Inspect `SKILL.md` and list its `references/` directory first so placement follows the skill's actual current structure rather than assumed file names.

## Frontend Evidence to Extract

- **Analyst-visible outcome:** What changed on the rendered surface (desktop and mobile viewports, loading/empty/error/decided states) versus what automated tests alone checked.
- **Ownership and reuse:** Whether labels, counts, statuses, or styles were duplicated across surfaces instead of fixed in one shared owner.
- **Interaction and copy defects:** Confusing action wording, ghost controls, conflated automated-control vs human-adoption badges, leaked backend terms, or layout regressions.

## Placement and Exclusion Rules

- **Match the target skill's progressive disclosure:** Put workflow and decision rules in `SKILL.md` only when they apply to every frontend task; place styling/component rules, analyst copy/terminology rules, and async/browser verification rules in whichever current reference under `references/` owns that concern (and update `SKILL.md`'s routing table if a trigger was missed).
- **Keep temporary checkpoints out of target rules:** Separate reusable frontend methods from restrictions of an installed compatibility path or superseded designs; never promote a temporary checkpoint into a permanent target rule.
- **Do not copy owned APIs or cross instruction layers:** Never copy component props or token values that source files already own. Flag needed changes to `src/AGENTS.md`, `DESIGN.md`, or `PRODUCT.md` for their respective owners instead of duplicating them inside `workbench-frontend`.
