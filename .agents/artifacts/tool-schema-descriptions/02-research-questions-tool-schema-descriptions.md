---
type: research-questions
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: "769e0239e2515978cb5d1640b00297beeeb57ff4"
flow: tdd
---

# Research Questions: Tool Schema Descriptions

Use local source, installed dependencies, and offline payload probes. For each finding, identify the active or retained consumer and distinguish the declared guidance, serialized schema, and runtime acceptance.

## Key Context Pointers

- [Request](01-request-tool-schema-descriptions.md) and [technical contract for tool inputs](../../../context/TECH.md#tool-inputs-and-framing-authority).
- [Native catalog](../../../convex/execution/agentCatalog.ts) and [existing nested-ID and Framing v20 tests](../../../src/__tests__/convex/integrations/model-input-nested-ids.test.ts).

```text
Native operation → agentToolSchemas → agentOperationInputSchema → Pi request
                                       └─ tool-set identity and profiles
Evaluation tools and structured outputs → their SDK adapters → provider request
```

## Questions

1. Which maintained paths send tool inputs or structured outputs to a model? For each path, where are descriptions authored, which conversions and adapters run, and what reaches the serialized request? Start with native Workbench, Sources, inspection, and validation, then check the [qualification reviewer](../../../scripts/evaluations/workbench-browser/campaign-review.ts), [source-selection experiments](../../../scripts/evaluations/source-selection/sources-approach-runner.ts), and [documentary-control output](../../../convex/integrations/documentaryControl.ts).
2. How does [`agentToolSchemas`](../../../convex/execution/agentDefinition.ts) carry `inputZodSchema` when supplied directly on an operation, by `modelOperation`, or by a profile variant? How does native `submit_completion` get its schema? Which registered definitions take each path, and which annotations survive in the four [Framing v20](../../../convex/domain/framingModelSchema.ts) variants?
3. How does [`agentOperationInputSchema`](../../../convex/integrations/modelInput.ts) handle descriptions on ordinary fields, root objects, and Convex IDs? Reproduce the reported cases for nullable IDs, repeated Zod schema instances, and cache reuse. For each case, identify whether it changes emitted text, prevents serialization, or is unreachable through existing definitions.
4. Where do current model-facing descriptions conflict with validation or normalization? Check Sources acquisition with an analyst URL and retained qualification snapshots with and without `observed_v1`. Check Framing v20 carry-forward and candidate membership. For each discrepancy, show the exact declaration, the applicable runtime branch, and an accepted or rejected representative input. Start with [acquisition](../../../convex/domain/savedMaterialAgentOperations.ts), [documentary access](../../../convex/domain/documentaryAccess.ts), [Sources projections](../../../convex/domain/sourcesAgent.ts), and [Framing validation](../../../convex/domain/framingCore.ts).
5. Which existing instructions explain otherwise structural or generic fields, and do those instructions reach the same model invocation? Check Workbench search focus, active message IDs and source-request targets, then Sources discovery focus, completion evidence IDs, and shared documentary reference and continuation rules. Identify the authoritative source of each rule and whether current guidance is complete.
6. How do tool declarations affect [tool-set identity](../../../convex/integrations/modelInput.ts), [input profiles](../../../convex/integrations/piModelProfiles.ts), and [retained invocation validation](../../../convex/execution/invocationLifecycle.ts)? Which existing tests verify final request parameters, stable retained schemas, and result or argument validation? Identify checks that can distinguish a schema change from a model behavior change without making a provider call.
