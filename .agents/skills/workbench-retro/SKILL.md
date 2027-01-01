---
name: workbench-retro
description: Use only on explicit user invocation to review completed work sessions and draft evidence-backed improvements to any workbench-* project skill (workbench-frontend, workbench-harness-development, or workbench-evaluation). Always ask the user to choose the target route first and wait for approval before writing.
disable-model-invocation: true
---

# Workbench Retro

Turn verified session experience into durable, scannable improvements to the project's `workbench-*` skills. Capture proven methods as well as corrections while keeping skills concise and free of session journals or one-off preferences.

## When to Use

Use only when the user explicitly invokes `$workbench-retro` to extract lessons from a session or revisit previously proposed skill changes. Invocation authorizes investigation and a draft; it never authorizes writing files without explicit approval.

## When Not to Use

Do not activate automatically after work, repeated corrections, or failures. Use the relevant specialist workflow for implementation, debugging, evaluation, or code review. Do not turn a one-off preference, an unverified guess, or an incidental implementation detail into a durable rule.

## 0. Always Ask the Target Route First (Mandatory Gate)

Before inspecting session history, reading target skills, or drafting any lesson, **always ask the user which route this retrospective targets** and wait for their reply. Do not skip this question even if the conversation appears to be about a specific area.

Offer these routes directly (using multiple-choice when available, otherwise a short numbered list):

| Route | Target skill | Reference to load after choice |
| --- | --- | --- |
| **Frontend** | [workbench-frontend](../workbench-frontend/SKILL.md) | [Frontend retro guide](references/frontend-retro.md) |
| **Harness development** | [workbench-harness-development](../workbench-harness-development/SKILL.md) | [Harness retro guide](references/harness-retro.md) |
| **Evaluation** | [workbench-evaluation](../workbench-evaluation/SKILL.md) | [Evaluation retro guide](references/evaluation-retro.md) |
| **Cross-skill** | Two or more of the above (ask which) | Load only the selected references |

Once the user selects the route (and any optional focus), load **only** the matching reference file(s) from the table above and proceed to Step 1.

## 1. Reconstruct Verified Session Evidence

Reconstruct what actually happened from the visible conversation, user feedback, diffs, and completed checks so every lesson rests on evidence rather than a fluent summary.

- **Extract five facts:** (1) intended outcome vs actual result, (2) effective sequences and tools, (3) user corrections, accepted decisions, and exceptions, (4) rejected approaches, observed failures, and verified causes, and (5) what was verified vs what remains uncertain.
- **Session history discipline:** Inspect external session history only when visible context is incomplete, using read-only history tools or local records. Never resume, fork, or modify a source session, and never merge unrelated sessions without confirmation.
- **Separate preference from cause:** Treat explicit user preferences as preferences; require concrete evidence for causal claims. Expose missing context and ask only the one focused question needed to resolve it.

## 2. Select Only Durable, Non-Redundant Changes

Inspect the target skill and its `references/` before proposing anything. Apply the route-specific placement and exclusion rules from the loaded reference.

- **Choose the right disposition:** For each candidate lesson, decide whether to (a) keep existing guidance as-is, (b) clarify an ambiguous condition or trigger, (c) add a missing verified method, (d) compress or replace duplicating/contradictory text, or (e) exclude a one-off choice or unverified hypothesis.
- **Fix the real failure mode:** If an existing clear rule was ignored, do not append a second copy of the same rule. Identify whether the failure came from discovery (routing trigger), scannability (buried in prose), or missing concrete check, and fix that mechanism.
- **Respect instruction layers:** Flag lessons that belong in another owner (`AGENTS.md`, `PRODUCT.md`, `context/TECH.md`, `DESIGN.md`, or a global skill) without expanding the editing scope of this retro.

## 3. Present the Exact Draft and Wait for Approval

Draft using the `writing-skills` rules: direct imperatives, atomic scannable bullets (1–2 sentences with bold lead-ins), progressive disclosure into `references/`, and neutral abstracted placeholders (never reuse a qualification or regression case as a teaching example).

- **Explain each proposed edit concisely:** state the supporting evidence or accepted preference, the exact target file and placement, why it improves future work, and the smallest relevant check.
- **Show exact text:** Show the full replacement for short passages or an exact diff for larger edits. `"No useful change"` is a valid outcome; never create session logs or permanent retro reports.
- **Hard approval gate:** Do not edit target files, save draft files, or create artifacts until the user explicitly approves the displayed proposal. A general request to improve a skill is not approval of unseen text; if the user requests substantive changes, show the revised draft and wait again.

## 4. Apply Only Approved Changes and Validate

- **Apply strictly within approved scope:** Recheck the target diff before editing so concurrent work is preserved (if newer edits conflict with the draft, explain and present an updated draft first). Do not edit application code, other skills, or reference docs, and do not commit, push, or launch paid evaluations under this workflow alone.
- **Validate structurally:** Check frontmatter, internal links and anchors, JSON if affected, whitespace, and `pnpm docs:check` / `pnpm exec biome format .` without installing new dependencies.
- **Report honestly:** State exact files changed, checks run, incomplete validations, and remaining uncertainty; never claim improved agent behavior without comparative evidence.
