# Harness Development Retro Guide (`workbench-harness-development`)

Load this reference only after the user selects the **Harness development** route in [SKILL.md](../SKILL.md).

## Target Surface

The editing target is `.agents/skills/workbench-harness-development/` ([SKILL.md](../../workbench-harness-development/SKILL.md), its current `references/` files, and `evals/evals.json`). Inspect `SKILL.md` and list its `references/` directory first so placement follows the skill's actual current structure rather than assumed file names.

## Harness Evidence to Extract

- **First divergence and owner:** Where a defect or friction first appeared (shared executor, domain operation, tool input schema, serializer, or model judgment) and whether fixing it required touching one shared owner or multiple agents.
- **Enforcement vs prose:** Whether the lesson is better enforced by a deterministic conformance check, boundary test, or schema rule rather than an extra skill bullet.
- **Reference discovery:** Whether an agent missed an existing rule under `references/` because the routing table trigger in `SKILL.md` was too narrow.

## Placement and Exclusion Rules

- **Match the target skill's progressive disclosure:** Keep universal harness workflow steps in `SKILL.md` and place specialized subsystem invariants (hot-path/lease constraints, advisory controls, recovery/settlement rules) in whichever current reference under `references/` owns that scope, updating `SKILL.md`'s routing table whenever a trigger was missed.
- **No hardcoded runtime values or phrase filters:** Never write model names, numeric thresholds, or model-specific phrase-filter lists into the skill; point to the canonical configuration owner instead.
- **Respect repository contracts:** Flag needed updates to `context/TECH.md`, `convex/execution/AGENTS.md`, or `AGENTS.md` without editing them under this retro.
