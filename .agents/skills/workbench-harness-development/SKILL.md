---
name: workbench-harness-development
description: Use when building or evolving the shared agent harness, adding or changing agent definitions, prompts, versions, tool schemas, or business operations, or fixing execution defects from qualification. Do not use for evaluation-only or UI-only work.
---

# Workbench Harness Development

Develop agents and business operations through the existing shared execution contracts. Turn demonstrated qualification defects into corrections and regressions at the owner that should protect all applicable callers.

## When to Use

Use for a new agent definition, a new business operation, a shared execution change, or implementation of a harness correction identified by qualification.

## When Not to Use

For evaluation-only work, use [workbench-evaluation](../workbench-evaluation/SKILL.md). Frontend-only changes use the frontend workflow. This skill does not authorize live calls, deployment or a new architecture.

## 1. Locate the Contract and Its Owner

For an agent capability, start with the useful result the analyst needs at that stage of the dossier. Identify the observations available to the agent, the decision the analyst retains and the actor or operation that must be able to continue from the result. Use that path to determine whether the change belongs in instructions, tools, or the handoff between them.

Use the [technical contract](../../../context/TECH.md) as architectural authority. Inspect the current implementation before choosing where to change it:

- [Agent catalogue](../../../convex/execution/agentCatalog.ts) and [definition contract](../../../convex/execution/agentDefinition.ts): registered versions, scopes, permitted operation references and domain completion.
- [Execution protocol](../../../convex/execution/executionProtocol.ts): operation capabilities, effects and typed outcomes.
- Existing execution modules: admission, invocation lifecycle, effect adoption, immutable journal/history, progress and publication.
- Existing domain and integration modules: business policy, evidence, provider access and domain-owned presentation.

For the requested behavior, identify the authoritative state, the enforcing module and its callers. Separate shared mechanics from domain policy and model judgment. A similar-looking operation is not automatically the same responsibility.

**Exit:** the proposed change has a named owner and an observable contract, without a parallel implementation.

## 2. Extend the Existing Mechanism

For a new agent, register its versioned schemas and definition through the static catalogues. Select its execution scope, authorized operations, context, progress deltas and completion contract. Reuse operation objects; adding an agent should not require an agent-specific branch in the execution driver.

For a new operation, choose its declared effect kind and use the existing business owner. Define canonical input, request identity, authority pin, observable outcome and adoption behavior through the operation contract. Keep domain effect, retained observation and effect adoption distinct. Progress returns verified deltas; the executor owns lifecycle and accounting.

Give every model-facing parameter guidance at its tool input schema, following the [tool input contract](../../../context/TECH.md#tool-inputs-and-framing-authority): describe a field whose meaning or rule its name does not carry, otherwise mark it evident with the reason. Write the description for the decision the model makes at that field; a field rule stated only in the tool description or the instructions does not reach that decision.

Keep mechanical parameters at the shared boundary that can derive them from observed state. Apply business validation in its domain owner. Pi retains the native generation/tool loop and compaction; Convex retains authority, persistence, scheduling, accounting and publication.

For instruction or context changes, use the definition's current composition and the shared renderer. Stable method appears once at the root; current domain facts cannot overwrite executor authority. Reuse the same business projection for generation, consultation and advisory review, and distinguish action applicability from tools offered to the active message. Verify the actual installed serializer, not only the intermediate prompt. Keep model effort selection in the existing capability-aware configuration owner; preserve explicit choices and engaged pins. Extend domain diagnostics through the existing bounded correction mechanism rather than adding agent-specific repair loops.

When relocating existing operations, move their bodies mechanically and establish preservation before rewriting behavior. Respect pinned records and versions; do not introduce an implicit migration or an extra compatibility layer.

### Writing for the Analyst

**Goal.** The analyst should grasp each text quickly and lose nothing that could change their judgment. Agents write long because they do not know where their text is read: from what they know, repeating the document, the date and the context is reasonable. So give an agent the facts about its reader before asking it to be brief. Shorter text that loses a speaker, a figure, a condition or a doubt is a failure, not a success.

- **Say what the dossier already gives, not how it looks.** The definition states which texts the analyst reads and which information the dossier already gives, or that the agent is technical and writes nothing the analyst reads. Never describe a table, a position or a cut text: the instruction becomes false when the screen changes, and describing the layout showed no benefit in recorded replies. Never ask an agent to avoid repeating something it was not told about.
- **Keep one writing rule.** The catalogue adds the shared rule to every agent the analyst reads, so all of them write the same way and one correction reaches them all. Do not copy or reword it in an agent.
- **State the agent's own duty.** Say what the text must contain, such as who makes a claim or the condition that changes it. Do not justify it by naming a control or another reader of the text.
- **Never give one length to a text that holds a variable number of facts.** A 40-word guide on contributions and an 80-word total on gaps were tried and removed: the first shortened the texts but came with fewer facts that limit a claim, the second was not followed. A length can fit one defined part, such as one sentence for one item. Never cut or refuse a text for its length: that would hide information instead of improving the writing.
- **Shorten by selection.** Recorded reasoning showed contributions kept as "useful context" right after the agent asked itself whether they were needed. Tell the agent what deserves a place, which is what serves the question, before how to write it.
- **State a tool limit as what the tool refuses.** An agent that is not told a limit learns it from a refusal; one that is told only a range sizes its work against the maximum instead of the need. State the enforced value once, at the field it bounds, with what happens beyond it and how to continue, and say what decides the number instead.
- **Protect what the agent leaves out.** When an agent is told that the dossier gives an item, the instruction and the test read the same list, and the test fails if the item leaves the screen, not if it moves. Otherwise the analyst would find it neither in the text nor on the screen.

These fixed descriptions are a first step. The direction is for agents to know what the analyst actually sees from recorded state. Keep them short and do not build a larger mechanism around them.

### Hot-Path Execution and Isolation Invariants

`convex-local-backend` reuses warm V8 isolates for queries but evaluates the full transitive module closure on every mutation and V8 action. Keep Tier 1 execution modules (`piStore`, `piControl`, `piControlReads`, `providerCallReceipts`) restricted to the `check-execution-boundaries.ts` external allowlist (`convex/server`, `convex/values`, `convex-helpers/validators`) and within the loaded-size ceiling of `check-hot-path-bundles.ts`; route pure `ctx.db` local operations through `operations.executeLocal` instead of adding a V8 `internalAction` hop.

Enforce `piLease` (`sessionId`, `writer`, `epoch`, `leaseUntil > now`) at every paid or mutating `pi-durable` boundary (`invocations.begin`, `stageRequest`, `retainRequest`, `authorizeDispatch`, `recordMissionModelAttempt`/`recordAttempt`, `operations.claim`/`executeLocal`/`settleLocalRollback`), while keeping post-dispatch factual retention (`recordModelReply`, `observeGeneration`, `requestBilling`) generation-only and never retaining `pi_writer_fenced` as an invocation output. In `scripts/evaluations/qualification/protocol.ts` tests, use temporary `git init` checkouts when testing preflight mechanics instead of hashing the full repository repeatedly.

**Exit:** the real registered path uses the existing executor and owners, with no copied business rule or second retry, budget, history or publication mechanism.

## 3. Convert Qualification Failures into Shared Regressions

Trace the original request through prepared model input, raw output, operation receipt, retained observation, adopted effect and published response. Locate the first demonstrated divergence before changing code.

Choose the correction boundary:

- Shared execution defect: correct the shared owner and cover applicable registered definitions.
- Domain defect: correct the business owner and verify its authorized consumers.
- Model or summarization error: separate task failure from execution failure. A prompt change is not deterministic enforcement; disclose what a bounded guard can and cannot verify.

Use TDD through the real public boundary. Reproduce the observed failure, then test the shared invariant and its important negative case. Exercise the consuming module rather than a copied helper. If a supposed shared correction requires patches in each agent, inspect the ownership leak before proceeding.

Keep raw observations and meaningful failure states inspectable. Do not turn unknown effects into retries, rewrite failed evidence or silently replace an invalid continuation with a different read. Before dispatching a new provider call during recovery, check whether a retained response is already recorded for that invocation, and keep provider completion separate from cost settlement so a recoverable response can be adopted while settlement remains pending without dispatching a duplicate paid call. When changing how calls or reservations are classified or counted, verify already-stored usage projections as well: start a regression from a pre-change stored state and deliver a late settlement so missed reservations or double deductions fail immediately.

A semantic failure does not by itself justify another phrase filter. Establish whether authoritative facts were missing, execution violated its contract, or the model misinterpreted valid input. Preserve the approved closed vocabulary; broader wording requires semantic assessment rather than an expanding list of model-specific exceptions. Locate the current hybrid response-control contract in [TECH](../../../context/TECH.md) before changing its behavior.

**Exit:** the regression catches the original failure and protects the relevant contract beyond the first agent that exposed it.

### Advisory Controls and Bounded Correction

An advisory assessment must not become a second execution authority. Integrate it through existing operations, provider receipts and domain completion, keeping the assessment separate from factual evidence and from permission to act. Reuse the authoritative fact projection and already-loaded records; refuse unsupported review capacity before additional I/O.

Keep defaults, score comparisons and validation in one configuration owner. Pin the policy version to the affected work and retain it for audit; do not copy model names or threshold values into callers or this skill. Test nondefault thresholds and exact comparison boundaries so hardcoded defaults would fail. Cover disabled control, exempt replies, historical records without policy metadata and configuration changes during active work.

Enforce correction limits at admission, offered capabilities and finalization rather than relying on a reminder. Test an actual continuation in which the model attempts a forbidden tool, retains a contradiction or encounters changed facts. Preserve raw drafts and receipts, prevent operation replay, and verify that no further generation escapes the configured bound. An advisory unavailable outcome may permit publication with an explicit reserve where the domain contract allows it; mandatory authority, structure, freshness and evidence failures retain their blocking behavior.

Exercise cancellation, uncertain dispatch and settlement-acknowledgement loss separately: retain known response/cost facts without granting stale adoption or blind retry. Verify the public summary and protected audit independently; an unavailable assessment exposes no invented score, and an advisory score is not general factual confidence.

## 4. Verify Architecture and Behavior

Use the existing [registry-wide conformance suite](../../../src/__tests__/convex/execution/operation-conformance.test.ts) and [execution ownership checker](../../../scripts/check-execution-boundaries.ts). Ensure a new binding is discovered and its fixture supplies its real scope; do not copy the same checks into a per-agent suite or bypass them with an allowlist.

Select checks for the changed contract: capabilities, authorization and generation fences; idempotency and retained effects; refusal recovery; history membership and progress; native continuation and published truth. For a recovery fix, exercise the actual worker wake-up after interruption rather than an isolated helper and assert the terminal state: one adoption and no duplicate provider call for an already-available result. Shared rules need representative coverage across affected definitions; domain rules need their authorized domain boundary.

Start with focused regressions. After behavior stabilizes, run the affected conformance, ownership and type checks. Use the installed owner to regenerate changed model-input profiles or bindings.

**Exit:** the boundary and its negative cases pass, architectural enforcement remains active, and unverified behavior is explicit.

## 5. Close the Bounded Development Lot

Use [workbench-evaluation](../workbench-evaluation/SKILL.md) for the final authorized qualification. Preserve the fixed core cases and distinguish execution integrity, full task success and explicit partial containment.

Finish with the owning changes, regression evidence, qualification scope and remaining limits. A material failure blocks acceptance of its affected capability. Accurate stylistic imperfections do not justify an unbounded series of patches or paid batches, and independent roadmap work can continue.
