---
name: workbench-frontend
description: Use when planning, building, changing, or reviewing UI screens, components, analyst copy, controls, navigation, or styling, including small fixes. Do not use for backend-only or evaluation work.
---

# Workbench Frontend

Make the economic question, interpretation, evidence, and next useful action understandable to the analyst. Keep the procedure proportional to the change.

## When to Use

Use for frontend planning, implementation, or review in this project, including small fixes and confusing labels or states. For a local fix, inspect the affected owners and callers; for recomposition or workflow changes, inspect the broader interaction.

## When Not to Use

Skip for backend-only work, dependency management alone, or unrelated documentation. If a narrower specialist procedure already owns the task, use this skill only for project integration checks without restarting discovery or imposing a redesign.

## 1. Establish the Reference

Establish the analyst's task and accepted baseline first so code changes do not regress the experience.

- **Inspect the baseline:** Read the working diff, affected route/view, and closest existing pattern, and state what the analyst needs to understand, inspect, or decide after the change (passing tests or scores alone do not establish that).
- **Separate three states:** Keep **delivered behavior** (working tree, runtime, [ROADMAP.md](../../../docs/ROADMAP.md)), **approved target** ([PRODUCT.md](../../../PRODUCT.md), [TECH.md](../../../context/TECH.md)), and **authorized change** distinct. A target requirement never certifies delivery or authorizes implementation.
- **Preserve unaffected affordances:** Compare the running surface with the accepted baseline across interactions, disclosures, mobile behavior, and failure states. An approved mockup authorizes only the composition it shows; truncation, disclosure, navigation targets, and control placement stay as installed unless explicitly changed.
- **Fix symptoms at their cause:** When feedback names a symptom (such as awkward wrapping or a gap), locate its cause and fix it in place before moving or removing elements; restate ambiguous requests first and recheck underlying behavior when feedback changes the diagnosis.
- **Resolve settled product choices:** Within an approved direction, apply settled product rules (lower analyst load, readable consequences before acting, analyst authority) and state the choice with its reason; ask only on genuine trade-offs or direction changes.
- **Respect active workflow guards:** Consult [TECH.md](../../../context/TECH.md) when current guards differ from the target. Never reintroduce retired corpus-approval stops, and never remove an enforced prerequisite in the UI before its replacement is implemented and verified.

## 2. Find Existing Owners and Load Only Needed References

Locate the owning shared module before editing so one rule keeps one maintenance path, while leaving consumer-specific geometry or placement local.

Read only the local reference matching your task:

| Concern | Reference |
| --- | --- |
| Styling, controls, feedback, badges, motion, or shared presentation | [Components and ownership](references/components-and-ownership.md) |
| Labels, counts, evidence states, action wording, or redundant metadata | [Analyst language and meaning](references/analyst-language.md) |
| Async work, recovery, approval, navigation, or verification scope | [Workflow and verification](references/workflow-and-verification.md) |

- **Style ownership first:** For styling edits, follow [maintain style ownership](references/components-and-ownership.md#maintain-style-ownership) before general-purpose examples; utility examples never override this project's stylesheet architecture or approved measurements.
- **Reuse before adding:** Inspect the real owner's API, a caller, and tests first. Reuse `src/components/workbench-ui` and `src/components/ui` primitives first; for additional AI conversation/agentic UI, prefer `@assistant-ui` adapted to the project's visual system via [shadcn](../shadcn/SKILL.md) and its MCP, inspecting styles/dependencies per [components-and-ownership.md](references/components-and-ownership.md).
- **Summarize substantial work:** For non-trivial changes, state **analyst need → owner and callers → scoped change → observable check** in chat (no extra artifact for small fixes).

Load specialist procedures only for their responsibility:

| Work | Skill |
| --- | --- |
| Visual exploration, composition, or polish | [Impeccable](../impeccable/SKILL.md) |
| Task order, progressive disclosure, or recovery | [Better UX Flow](../better-ux-flow/SKILL.md) |
| UI implementation or accessibility | [Frontend UI Engineering](../frontend-ui-engineering/SKILL.md) |
| Installed primitives and component APIs | [shadcn](../shadcn/SKILL.md) |
| Motion behavior | [Motion React](../motion-react/SKILL.md) |

## 3. Check Meaning and Composition Together

Apply semantic checks whenever meaning changes and composition checks whenever visibility or layout changes:

- **Read actual analyst copy:** Review the real English text, accessible names, alerts, disabled reasons, and terminal outcomes using [analyst-language.md](references/analyst-language.md).
- **Lead with question and interpretation:** On appraisal or synthesis views, make the economic question and current interpretation understandable before supporting taxonomy, keeping support, objections, decisive unknowns, and economic implications reachable without reconstructing the argument from raw assertions. Follow the owning product section rather than inventing a fixed layout or a new assessment scale.
- **One derivation per fact:** For every visible badge, count, or status, verify its input, what it establishes, and the decision it supports. When merging or relocating surfaces, list every statement of the same fact across surfaces and keep one shared derivation (two owners producing different wording is an ownership defect to fix at the owner).
- **Consistent signals and contracts:** Verify label, color, icon, placement, and action tell the same story, preserving authoritative distinctions between evidence availability, analytical support, proposed judgment, and human adoption.
- **Recognizable controls and help:** Use visible button variants with meaningful icons (not ghost text) for card/row actions, follow [DESIGN.md's chevron rule](../../../DESIGN.md#motion-and-state) on expandable rows, name each action's concrete effect ("Update model", not "Update"), and attach short contextual help where a consequence or state is not self-evident.
- **Full lifecycle states:** Check every state an element passes through (pending, chosen, running, decided, superseded) in its real surrounding context. Keep a recorded decision visually recognizable as that decision next to thread prose and neighboring cards, and keep retired terms out of receipts as well as choices.
- **Bounded collections and decision placement:** Keep long lists inside a bounded scrollable region with one footer stating shown count out of real total (plus `Load more` when more remain), prefer focused sub-views or list-beside-detail over stacking every collection, and place decision-relevant information where the analyst sees it before acting (using disclosure for secondary detail).
- **Stress realistic edge data:** Check composition with long titles, missing metadata, partial readings, and unavailable states; inspect delivered behavior separately from mockups.

## 4. Verify and Report

- **Match checks to the failure mode:** Use [workflow-and-verification.md](references/workflow-and-verification.md) to pick checks that can expose the affected failure. Verify the real protected path when its behavior changes, or report unavailable access/data as an incomplete check.
- **Gallery vs live integration:** Keep gallery fidelity distinct from live screen integration; verify the consumer's real data and operation boundary, not just illustrative callbacks.
- **Diff hygiene and honest handoff:** Audit the diff for duplicated rules, unrelated edits, or values still bypassing the shared owner (unfinished work is reported as incomplete, never as an acceptable limitation). Report user-visible outcome, owners changed, exact checks run, browser states inspected, and remaining uncertainty without claiming visual acceptance from automated checks.
