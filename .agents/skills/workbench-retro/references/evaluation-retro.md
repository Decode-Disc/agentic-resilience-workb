# Evaluation Retro Guide (`workbench-evaluation`)

Load this reference only after the user selects the **Evaluation** route in [SKILL.md](../SKILL.md).

## Target Surface

The editing target is `.agents/skills/workbench-evaluation/` ([SKILL.md](../../workbench-evaluation/SKILL.md), its current `references/` files, and `evals/evals.json`). Inspect `SKILL.md` and list its `references/` directory first so placement follows the skill's actual current structure rather than assumed file names.

## Evaluation Evidence to Extract

- **Design alignment:** Whether the dispatched prompt actually requested every category scored by the rubric or answer key, and whether scoring was independent and blind.
- **Attribution quality:** Whether the agent read full model reasoning and full dispatched inputs before blaming the model or discarding an approach, and separated harness, tooling, model, and provider causes.
- **Cost and scope discipline:** Whether explicit budget authorization, dry-run checks, OpenRouter guardrails, and bounded stopping criteria were respected.

## Placement and Exclusion Rules

- **Match the target skill's progressive disclosure:** Add a rule to `SKILL.md` only if it prevents a failure across all evaluation types (probes, replays, and campaigns); route specialized procedures (campaigns, routing, hybrid control, corrective batches, archiving, reviewer missions) to whichever current reference under `references/` owns that scope and verify `SKILL.md`'s routing table triggers it.
- **Anti-contamination (hard rule):** Never reuse a real qualification, regression, or evaluation case (company name, specific passage, or recorded answer key) as a teaching example in any skill or reference — abstract every pattern into short neutral placeholders so future evaluations still measure generalization.
- **No frozen historical parameters:** Never encode a historical model ID, tariff, budget ceiling, or acceptance threshold as permanent authority; flag needed updates to `context/TECH.md` or `PRODUCT.md` for their owners.
