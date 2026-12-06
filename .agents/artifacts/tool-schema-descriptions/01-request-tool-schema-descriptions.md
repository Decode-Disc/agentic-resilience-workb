---
type: request
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: "769e0239e2515978cb5d1640b00297beeeb57ff4"
flow: tdd
---

# Original Request: Tool Schema Descriptions

Re-explore the whole maintained repository after the Framing v20 implementation. Find other places where a field description authored with `.describe()` is lost, replaced, or absent from the schema sent to a model. Include native agents, shared projections and serializers, provider adapters, and evaluation tools. Check whether field guidance that survives serialization agrees with what the runtime accepts.

The selected RPI flow is research followed by a technical design document. The audit is offline. Research and technical design are separate from implementation and live qualification.

## Source Pointers

- [Framing v20 model schema](../../../convex/domain/framingModelSchema.ts) and [prior Framing implementation outline](../framing-v19-qualification-corrections/05-structure-outline-qualification-corrections.md) establish the original case. The new request covers the repository beyond Framing.
- [Agent tool projection](../../../convex/execution/agentDefinition.ts), [model schema serializer](../../../convex/integrations/modelInput.ts), and [Pi tool adapter](../../../convex/integrations/piModelAdapter.ts) are the shared path.
- The repository SHA identifies the audit baseline. The prior audit also read local changes in the same checkout. Establish the exact code examined before reusing any findings.
