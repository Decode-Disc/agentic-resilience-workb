---
name: workbench-evaluation
description: Use when qualifying the harness or model-backed paths, comparing models, prompts, retrieval, or analytical approaches (replays or paid runs), interpreting results, or diagnosing evidence or reasoning failures. Not for unit tests or UI-only checks.
---

# Workbench Evaluation

Decide which approach produces useful evidence or a defensible analytical result at an acceptable cost. Keep the analyst's actual question, inspectable reasoning, and ability to continue the workflow ahead of benchmark scores.

## When to Use

Use when qualifying the agent harness or a model-backed application path, comparing models, prompts, retrieval, source-selection policies, or analytical approaches, interpreting recorded results, or diagnosing evidence or reasoning failures.

## When Not to Use

Skip for standalone unit tests, visual-only UI checks, security audits, or performance investigations. Respect the requested mode: inspection and planning remain read-only (use archive preview instead of writing snapshots).

## Choose the Investigation and Load Only Needed References

Select the smallest investigation that answers the decision using existing evidence before proposing paid work:

| Request | Procedure and stopping point |
| --- | --- |
| Interpret recorded results | Reconstruct conditions, explain what saved observations establish, and stop with visible unknowns; do not launch a new run merely because the record is incomplete. |
| Diagnose lost evidence | Trace the source or passage through capture, selection, prepared input, and downstream material; stop at the first demonstrated loss or missing observation. |
| Examine an analytical result | Trace the disputed assertion, question use, appraisal, or synthesis relationship to its inputs, reasoning, and controls; separate reasoning errors from missing evidence, unfinished checks, or pending human decisions. |
| Qualify a harness or path | Separate execution integrity from answer quality across request, operation result, persisted state, published reply, and continuation; name which boundaries were actually exercised. |
| Compare approaches | Define the decision and common conditions, run the smallest informative authorized comparison, and stop at the agreed evidence boundary. |

Load supporting references only when your task enters their scope:

| Scope | Reference |
| --- | --- |
| Running `--campaign` lots, configuring OpenRouter routing/`max_price` guardrails (campaigns or probes), or browser qualification | [Campaign execution and routing](references/campaign-and-routing.md) and [Campaign CLI/manifests](references/campaigns.md) |
| Evaluating hybrid response control (advisory controller / reserves) | [Hybrid response control](references/hybrid-control.md) |
| Corrective batches, offline probes (`probe.ts`), stopping rules, or archiving | [Corrective batches and archiving](references/corrective-batches-and-archiving.md) |
| Independent Pi reviewer mission and first-divergence method | [Reviewer mission](references/reviewer-mission.md) |
| User-facing lot report structure | [Lot report example](references/lot-report-example.md) |

## Non-Negotiable Pre-Dispatch Gates

Apply all of these before proposing or running any paid inference, retrieval, or subscription call:

- **Explicit authorization:** Never dispatch paid calls without explicit user approval for the exact lot, model routes, effort, scenario count, and cost ceiling. A skill invocation or historical approval never authorizes a new run.
- **Freeze before dispatch:** Freeze captures, prepared inputs, reference judgments (with author and unresolved items), code identities, model routes, and reasoning settings before dispatch. Keep reference labels and answer keys out of provider inputs, and never pool different conditions into one ranking.
- **Derive checks from the product:** Derive every declared check from the governing passage in `PRODUCT.md` and name it by that requirement. A failure on a check stricter than the product is a battery defect to fix in the check, not a reason to tune agent instructions.
- **Prompt ↔ rubric alignment check (required in every budget request):** Before asking to spend budget on any probe or campaign, state in 3 short lines inside the authorization request: (1) what the prompt actually asks the model, (2) every category the rubric or answer key scores, and (3) a dry-run verification on 1–2 concrete reference cases confirming the prompt explicitly requests every scored category. Never reuse an answer key from a prior experiment without passing this check.
- **Independent scoring:** Whenever evaluation scoring is not purely mechanical, use a separate blind judge (or independent reviewer) that does not know which arm produced each output; never self-score your own probe outputs to declare a pass or fail.
- **Boundary, authority, and showcase discipline:** Name the evaluated boundary (framing, documentary preparation, assertion/use admission, appraisal, synthesis) and consider a deterministic alternative before assuming a model or prior acquisition. Early framing suggestions never establish company facts; evaluation never bypasses research-start authority, activates an unavailable route, or removes enforced compatibility checkpoints before their replacement is verified. Reuse the curated showcase instead of creating a competing golden dossier; offline evaluation never certifies application delivery.
- **Model configuration integrity:** Freeze model and reasoning effort independently per role using the capability-aware catalogue recommendation (flag deliberately low/disabled effort as a stress condition; medium is not an admission floor and never invent unsupported levels). Verify actual model, effort, instruction placement, and business projection in the dispatched request rather than trusting a manifest declaration.
- **Time-sensitive and held-out discipline:** For time-sensitive questions, preserve original wording, dossier state, and effective date (keep reference events out of inputs unless supplied). Keep development cases distinct from held-out checks, report prior exposure, and match semantic evaluation to the submitted object and intended use.

## Separate Harness Reliability from Model Quality

A weak model can expose mechanical defects a stronger model avoids by chance. Judge execution integrity and economic usefulness separately so model selection never hides a broken boundary.

| Dimension | Evidence to examine |
| --- | --- |
| Harness and application integrity | Authorization, actual state transitions, truthful published status, bounded completion, recovery after refusal or concurrent edits, retained messages, and native conversation continuity. |
| Model task quality | Economic specificity, preservation of requested meaning, useful clarification, evidence use, supported inference, and readable analyst-facing language. |
| Exercised path | Deterministic fixture, isolated-persistence inference, or protected browser through the live app. Name the runtime and simulated boundaries; none certifies another. |

- **Stress vs quality candidates:** Use the user's selected inexpensive stress model while mechanical harness defects remain, then qualify the stronger quality candidate afterward unless asked otherwise. Keep roles explicit and never silently substitute a cheaper or similarly named model.
- **Mandatory full-reasoning inspection before attribution:** Perform available in-scope read-only inspection and the cheapest safe targeted isolation check now — never defer accessible verification to another user prompt. Before attributing any failure, refusal, side observation, or low recall to the model (or discarding an approach), read the decisive call's **full reasoning**, full dispatched prompt/inputs, tool results, history, identifiers, and raw response — never keyword-matched excerpts. Ask what in the entire input made the model's response rational; without that inspection, report the cause as **not investigated**, never as a model limit.
- **Trace recovery and format failures to their exact boundary:** Separate refusal, recorded feedback, continuation admission, actual provider dispatch, and changed arguments (an undispatched refusal leaves correction untested, prose announcing repair is not evidence fields changed, and reusing an idempotent refusal is not a second executed effect). Identify the exhausted bound and its owner (including whether global authority remained when an evaluator sublimit stopped work), and inspect existing recovery code/regressions before proposing a replacement. For output-format failures, distinguish instruction schema, tool-argument schema, JSON-only mode, and provider-enforced JSON Schema, verify endpoint capabilities, and treat an improvement opportunity as neither the stop cause nor authority to change transport.
- **Attribute cleanly:** Classify the first demonstrated divergence as harness, evaluation tooling, model, provider/runtime, demonstrated interaction, or unresolved cause, citing the decisive artifact. Never diagnose a timeout from elapsed time alone, and distinguish useful elaboration from unsupported facts or invented analyst intent.

## Interpret Results Honestly

- **Separate distinct judgments:** Keep source inclusion, exact-span retention, equivalent useful evidence, quotation validity, factual support, human adoption, automated control outcomes, and downstream analytical correctness distinct. A JSON-valid reply or favorable retrieval/match count never proves workflow completion or appraisal/synthesis quality (which requires inspecting objections, unknowns, permitted evidence, revisions, and diagram-to-note coherence); inspect equivalent evidence and downstream reachability for every apparent miss.
- **Replay limits:** Observed captures and investigator-reviewed replays never establish fresh-discovery or unfamiliar-company robustness; design a separate multi-company check before making robustness claims, and prefer useful imperfect sources with visible restrictions over unjustified exclusion.
- **Separate outcome counts and costs:** Report attempted scenarios, completed responses, correct persisted effects, useful task outcomes, unavailable/invalid/inconclusive results, and disagreements separately. Keep estimates, provider-reported charges, and unresolved reservations distinct.
- **Preserve history:** Never rewrite failed attempts or original scores; when later diagnosis invalidates an interpretation, append a dated correction while keeping raw observations intact.

## Required Evaluation Closeout

An evaluation is incomplete until the user receives a causal diagnosis and an actionable capability decision directly in the reply (not hidden behind a link). Apply this checklist to completed, interrupted, and inconclusive runs:

1. **Pre-closeout sanity check:** Before concluding or discarding an approach, explicitly verify and report: *Did I read the full reasoning and full dispatched inputs of the failing calls, and did anything in the prompt, rubric, or inputs make the model's output rational?*
2. **Observed consequence and evidence:** State what the analyst requested, what actually happened, and the decisive request/output/state check, separating useful retained material, failed work, and untested stages.
3. **Attribution and certainty:** Name the first failing boundary and causal mechanism (quoting the model's reasoning paired with the prompt/input/harness behavior that produced it), separating confirmed defects, supported inferences, and unresolved causes.
4. **Classify automated-review findings after reading raw responses:** Label each material failure as **Material defect** (misleads analyst, violates invariant, or changes investigation — report cause and fix), **Legitimate but minor** (product-supported, low consequence — no instruction tuning), or **Stricter than the product** (cite `PRODUCT.md` — fix the check/reviewer, not the agent). Disagree with the reviewer when evidence supports it.
5. **Concrete next action and capability decision:** Name the owning boundary and smallest coherent fix; if unresolved, name the artifacts already read, the exact missing observation, and an isolation step (`"remains to be verified"` without them is not a closeout). State what can proceed, what remains blocked, actual call count, reconciled costs/reservations, and one concrete decision for the user without treating a recommendation as implementation or paid-execution authority (unused budget never justifies another lot; see [lot-report-example.md](references/lot-report-example.md)).
