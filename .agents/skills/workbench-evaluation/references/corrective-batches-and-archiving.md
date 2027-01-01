# Corrective Qualification Batches, Offline Probes, and Archiving

Read this reference when running bounded corrective qualification batches, writing an ad hoc offline probe (`probe.ts`), deciding when to stop a study, or archiving retained experiment evidence.

## Keep Corrective Qualification Bounded

Correct a related set of failures at their shared owning boundary, then evaluate one frozen battery against explicit exit criteria so unrelated roadmap work can keep moving.

- **Frozen battery and provenance:** Start from [continuity-cases.json](../../../../scripts/evaluations/qualification/continuity-cases.json) for conversation reliability. Record battery hash, fixture provenance, model/route/effort, code fingerprints, runtime boundary, and repetitions before dispatch.
- **Additive coverage:** Preserve prior core cases when adding coverage, and label new cases separately (different state, forced compaction, or browser transport is new coverage, not an interchangeable rerun). Cross relevant states (unstarted, active, human prerequisites) with compaction rather than testing each only in isolation.
- **Three separate outcomes:** Report execution integrity, semantic task success, and transparent containment separately by comparing original role-bearing messages, saved framing, operation receipts, and current state against the published answer. Record whether a guard actually activated (model avoidance does not qualify a guard; cite deterministic fault coverage separately).
- **Deterministic reproduction first:** Reproduce related defects deterministically through the public boundary before paid dispatch, and prefer fixes in the shared owner (a prompt instruction is not deterministic enforcement). Disclose closed-vocabulary guard boundaries instead of claiming verification of arbitrary paraphrases.
- **Repeatability without cherry-picking:** Run the unchanged core battery on the final candidate with authorized repetitions to expose variability (a single pass does not prove absence of a defect; a few repeats do not prove a general reliability rate). Retain failed originals, classify first divergence, and never remove failed cases, alter expected meanings, substitute models, or pool later fixes into the original result.
- **Capability-specific exit:** Block acceptance only on material state, authority, evidence, or provenance failures; record unresolved model limits and proceed with independent roadmap work. Unused budget alone never justifies another paid batch.

## Offline Probes Importing Production Code

- **Use the smallest compatible runner:** Inspect existing test and replay runners before writing an offline probe, pick the smallest runner supporting the module's imports and runtime, and smoke-test the real module import first.
- **Minimal mocking:** Use a custom loader only when established tooling cannot exercise the boundary. Keep production code unchanged, mock only external or nondeterministic boundaries, and treat import/setup errors as probe failures rather than application defects.

## Define When to Stop

- **Decision-linked batches:** Before proposing a new batch, name the specific observation that would change the decision (adopt, retain current, or mark insufficient). Do not invent numerical targets; propose a concrete decision condition for user agreement.
- **Stop conditions:** Stop when the agreed question is answered, the authorized limit is reached, or another measurement cannot resolve the remaining uncertainty. If results are inconclusive, report that plainly; a small score difference alone never justifies expanding a study or replacing an adequate lower-cost approach.

## Archive Retained Evidence

Results used in a conclusion need recoverable inputs: captures, protocols, references, catalogs, exact request manifests, response/error and cost journals, relevant uncommitted code snapshots (Git HEAD alone is insufficient), and the report. Resolve external replay inputs (including `/tmp`) explicitly; a summary never replaces raw bytes.

- **Campaigns:** Inspect the runner's native archive record first, and use the archive command only for missing required inputs or supplementary evidence.
- **Archive command:** Run `pnpm evaluation:archive --help` for options and recovery rules, preview with `--dry-run`, then execute without `--dry-run` (excluding secrets and runtime config). Do not recreate copying, hashing, packing, or verification manually.
- **Report archive state:** Link the report to the returned archive record, state verified status, scope, missing inputs, and local-only storage limitations, and never describe an incomplete or failed archive as reproducible. Never remove originals as part of this workflow.
