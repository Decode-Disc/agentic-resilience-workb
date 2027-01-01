---
name: workbench-harness-development
description: Use when building or evolving the shared agent harness, adding or changing agent definitions, prompts, versions, tool schemas, or business operations, or fixing execution defects from qualification. Do not use for evaluation-only or UI-only work.
---

# Workbench Harness Development

Develop agents and business operations through the existing shared execution contracts. Turn demonstrated qualification defects into corrections and regressions at the owner that protects all applicable callers.

## When to Use

Use for a new agent definition, a new business operation, a shared execution change, or implementing a harness correction identified by qualification.

## When Not to Use

For evaluation-only work, use [workbench-evaluation](../workbench-evaluation/SKILL.md). For UI-only changes, use [workbench-frontend](../workbench-frontend/SKILL.md). This skill does not authorize live calls, deployment, or a new architecture.

Load supporting references only when your task enters their scope:

| Scope | Reference |
| --- | --- |
| Writing or changing analyst-facing agent prompts, shared writing rules, length or tool-limit guidance, or dossier-context declarations | [Writing for the analyst](references/writing-for-the-analyst.md) |
| Adding a pure `ctx.db` local operation, editing Tier 1 hot-path modules (`piStore`/`piControl`/`piControlReads`/`providerCallReceipts`), enforcing `piLease`, or writing `protocol.ts` preflight tests | [Hot-path and lease invariants](references/hot-path-and-leases.md) |
| Advisory response controls, bounded correction limits, interruption/cancellation recovery, provider-call deduplication, or changing call/reservation counting and late settlement | [Advisory controls and recovery](references/advisory-controls-and-recovery.md) |

## 1. Locate the Contract and Its Owner

Start from the useful result the analyst needs at that dossier stage: identify the agent's available observations, the decision the analyst retains, and the actor or operation continuing from the result. Use that path to decide whether the change belongs in instructions, tools, or the handoff between them.

Inspect [context/TECH.md](../../../context/TECH.md) and the owning modules before editing:

- **Agent registry:** [agentCatalog.ts](../../../convex/execution/agentCatalog.ts) and [agentDefinition.ts](../../../convex/execution/agentDefinition.ts) (registered versions, scopes, permitted operations, domain completion).
- **Execution protocol:** [executionProtocol.ts](../../../convex/execution/executionProtocol.ts) (operation capabilities, effects, typed outcomes).
- **Shared execution vs domain owners:** Separate shared mechanics (admission, lifecycle, effect adoption, journal, progress, publication) from domain policy, evidence, provider access, and domain presentation. A similar-looking operation is not automatically the same responsibility.

**Exit:** Named owner and observable contract, with no parallel implementation.

## 2. Extend the Existing Mechanism

- **New agents:** Register versioned schemas and definitions through the static catalogues with scope, authorized operations, context, progress deltas, and completion contract. Reuse operation objects rather than adding agent-specific branches to the execution driver.
- **New operations:** Declare effect kind in the existing business owner with canonical input, request identity, authority pin, observable outcome, and adoption behavior. Keep domain effect, retained observation, and effect adoption distinct; progress returns verified deltas while the executor owns lifecycle and accounting.
- **Tool input schemas:** Follow [tool inputs and framing authority](../../../context/TECH.md#tool-inputs-and-framing-authority): describe every model-facing parameter whose meaning or rule its name does not carry (otherwise mark it evident with the reason). Write the description for the decision at that field — a rule stated only in the tool description or instructions does not reach that decision.
- **Execution boundaries:** Derive mechanical parameters at the shared boundary from observed state and validate business rules in the domain owner. Pi owns the native generation/tool loop and compaction; Convex owns authority, persistence, scheduling, accounting, and publication.
- **Instructions, projections, and model config:** Compose instructions through the definition's shared renderer (stable method once at root; domain facts never overwrite executor authority). Reuse one business projection across generation, consultation, and advisory review, distinguish action applicability from tools offered to the active message, verify the installed serializer (not just the intermediate prompt), keep model effort in the capability-aware config owner while preserving explicit choices and engaged pins, and extend diagnostics through the existing bounded correction mechanism instead of agent-specific repair loops.
- **Mechanical moves and pinned versions:** Move existing operation bodies mechanically and prove preservation before rewriting behavior. Respect pinned records and versions without implicit migrations or extra compatibility layers.

**Exit:** The registered path uses the existing executor and owners, with no copied business rule or second retry, budget, history, or publication mechanism.

## 3. Convert Qualification Failures into Shared Regressions

Trace the original request through prepared model input, raw output, operation receipt, retained observation, adopted effect, and published response, and locate the first demonstrated divergence before changing code.

- **Pick the owning boundary:** Fix shared execution defects in the shared owner (covering applicable registered definitions); fix domain defects in the business owner (verifying authorized consumers); for model/summarization errors, separate task failure from execution failure and disclose what a bounded guard can and cannot verify (a prompt change is not deterministic enforcement).
- **TDD through the public boundary:** Reproduce the failure, then test the shared invariant and its key negative case through the real consuming module (never a copied helper). If a supposedly shared fix requires per-agent patches, inspect the ownership leak first.
- **Preserve raw failure evidence:** Keep raw observations and meaningful failure states inspectable; never turn unknown effects into blind retries, rewrite failed evidence, or silently substitute a different read for an invalid continuation.
- **No ad hoc phrase filters:** A semantic failure does not justify adding another phrase filter. Check whether authoritative facts were missing, execution violated its contract, or the model misinterpreted valid input; preserve the closed vocabulary and check [context/TECH.md](../../../context/TECH.md) before changing hybrid response control.

**Exit:** The regression catches the original failure and protects the shared contract beyond the first agent that exposed it.

## 4. Verify Architecture and Behavior

- **Shared conformance gates:** Use [operation-conformance.test.ts](../../../src/__tests__/convex/execution/operation-conformance.test.ts) and [check-execution-boundaries.ts](../../../scripts/check-execution-boundaries.ts). Ensure new bindings are discovered with real-scope fixtures rather than copying checks into per-agent suites or adding allowlist bypasses.
- **Targeted contract checks:** Cover the changed contract (capabilities, authorization/generation fences, idempotency, retained effects, refusal recovery, history, progress, native continuation, published truth). Run focused regressions first, then affected conformance, ownership, and type checks, and regenerate changed model-input profiles or bindings via their installed owner.

**Exit:** Boundary and negative cases pass, architectural checks remain active, and unverified behavior is explicit.

## 5. Close the Bounded Development Lot

Hand off to [workbench-evaluation](../workbench-evaluation/SKILL.md) for final authorized qualification, preserving core cases and separating execution integrity, full task success, and partial containment. Report owning changes, regression evidence, qualification scope, and remaining limits; block acceptance on material failures without starting unbounded patch loops for accurate stylistic imperfections.
