---
date: "2026-12-05T12:30:00+01:00"
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: "769e0239e2515978cb5d1640b00297beeeb57ff4"
topic: "Tool schema descriptions"
type: research
tags: [research, tool-schemas, native-execution]
status: complete
flow: tdd
---

# Research: Tool Schema Descriptions

## Research Question

Where does the Workbench repository author tool and structured-output descriptions, what reaches the model, and where does that guidance diverge from the runtime? The [six research questions](02-research-questions-tool-schema-descriptions.md) cover transport paths, projection, serializer behavior, runtime acceptance, other instruction surfaces, and retained execution.

## Research Methodology

Read maintained source and the installed adapters. Ran local Bun probes against actual application exports and read or ran the tests cited below. The baseline is the recorded commit plus existing working-tree changes to Framing guidance, skill content and profiles. The installed versions were Zod 4.6.7, `convex-helpers` 0.1.137, AI SDK 7.0.138 and `@earendil-works/pi-ai` 1.6.1. The probes stop before network dispatch or use deterministic local transport fixtures. They establish request construction and validation behavior. Model interpretation was outside the verification boundary.

## Summary

Workbench v20 preserves the authored field descriptions in all four `adjust_framing` variants through OpenRouter request construction. The shared projection silently discards the same Zod metadata when declared directly on an operation without `modelOperation`. The latter behavior was reproduced with an existing fixture operation and an annotated input. It has no current authored-schema consumer.

Sources has two current differences between tool prose and runtime acceptance. Other field guidance is supplied elsewhere in the same invocation. An emitted description changes both the native tool-set digest and the input-profile key.

## Detailed Findings

### 1. Native tools, evaluation tools, and structured outputs take distinct transport paths

| Path | Source of model-visible descriptions | Evidence at the serialization boundary |
| --- | --- | --- |
| Workbench, Sources, saved-material inspection, conversation and execution validation, including retained bindings | Operation or projection supplies the tool name and prose. The canonical Convex input supplies field structure. Framing v20 also supplies an authored Zod input. | A local sweep serialized 4,181 declarations across 728 calibration tool sets for 28 registered definitions. This includes repeated declarations across variants. Eight occurrences of `adjust_framing` carried `inputZodSchema`. The four current non-Workbench bindings exposed 17 distinct tool-name and parameter-schema combinations in their default projections with only generated ID descriptions. |
| Pi qualification reviewer | `read`, `ls`, `grep`, and report tools write field descriptions directly in JSON Schema. | Source trace shows the reviewer registers those schemas directly with Pi. Its provider hook adds routing metadata. |
| Source-selection experiments | AI SDK `ToolLoopAgent` takes direct Zod inputs with guidance in tool prose. Comparison and quality-study scripts construct raw response schemas with types and allowed values. | Source and adapter inspection found no field `.describe()` on these tool declarations. |
| Backend one-shot output | Documentary control annotates diagnostic fields on its Zod response schema. Source comparison and qualification use structured output schemas. | Documentary control sends the schema through `Output.object` and the installed OpenRouter adapter builds `response_format`. The mocked-fetch test asserts the enclosing response shape. Exact diagnostic description text was inspected in code. |

### 2. Framing v20 forwards an authored schema through its custom projection

`agentToolSchemas` first checks a supplied profile variant, then the definition's `modelOperation`, then the default projection. The default builds a new object containing only the description and Convex validator. The emitted tool retains `inputZodSchema` only when the selected projection carries it. For `native_tool` completions the definition's Convex completion validator becomes `submit_completion` with the shared completion description. Start at [`agentToolSchemas`](../../../convex/execution/agentDefinition.ts#L275) and the [profile variant producer](../../../convex/domain/workbenchAgent.ts#L659).

| Framing v20 variant | Required inputs in the OpenRouter schema | Authored descriptions |
| --- | --- | --- |
| Initial, one message | `content`, `eventBasis` | 9 |
| Initial, multiple messages | `messageId`, `content`, `eventBasis` | 10 |
| Established, one message | `content` | 9 |
| Established, multiple messages | `messageId`, `content` | 10 |

Each request's `function.parameters` matched the actual `piToolMetadata` schema. This includes the authored description of the active analyst's `messageId` and both occurrences of the passage reference description. `expectedRevision` is absent in all four projections. The offline probe used the installed OpenRouter adapter, the production `preparePiModelPayload` hook, and a fetch guard. Fetch count was zero. The paired fixture probe produced `{"type":"number"}` for a directly declared field and `{"type":"number","description":"Position in the fixture"}` when `modelOperation` returned the same schema. See [Framing declarations](../../../convex/domain/framingModelSchema.ts) and [Pi metadata](../../../convex/integrations/piModelAdapter.ts#L12).

### 3. Zod fields keep descriptions when their ID paths match the Convex validator

`agentOperationInputSchema` chooses the authored Zod object or converts the Convex validator. It converts to draft-7 and walks the canonical Convex validator for ID table paths. The custom-schema override emits those IDs as strings and uses the authored description when present. The cache chooses the Zod object as its key when supplied. See [conversion and cache](../../../convex/integrations/modelInput.ts#L211).

| Input to the real serializer | Offline result |
| --- | --- |
| Described ordinary field, ID, optional ID, or ID array item | The property or item schema contains the description. |
| Described root object | The root description disappears after `.strict()`. |
| `zid(...).nullable()` paired with `v.union(v.id(...), v.null())` | `Unsupported custom model input schema at properties.id`. The Convex walk expects `.anyOf.0` while the Zod override reports the field path. |
| Same `zid` instance at two properties | `Canonical Convex ID schema was not converted`. Zod visits the shared node once while the path accounting expects both ID positions. |
| Same authored object paired with two distinct canonical ID tables | The second lookup reused the first table's generic text. The authored object identity is shared while the fallback text depends on the canonical table. |

The last four cases require schemas absent from the current catalog. The existing nested-ID test exercises Convex-derived arrays and unions and confirms their generic ID annotations.

### 4. Sources and Framing can accept a schema-shaped argument that later fails validation

| Case | Model-visible contract | Runtime behavior and evidence |
| --- | --- | --- |
| Sources `acquire_document.reference` | Shared prose permits an issued reference or an exact URL from the active analyst message. The field is a string. | `parseDocumentaryReference("https://example.com/filing")` returned no reference. A versioned source token parsed. The [Sources resolver](../../../convex/domain/documentaryAccess.ts#L120) supports issued source, refresh and observed-destination refs. For a raw URL none of those branches sets a source or destination, and the resolver returns `source_reference_not_observed` via the refusal path. Parser executed offline. Resolver branch inspected. |
| Sources `submit_documentary_qualification` | Both projections say the harness binds versions. | With `observed_v1`, the rendered schema omits `expectedTaskId` and `changes[].expectedVersion`, and normalization binds values from the observed qualification. Without the marker the rendered schema requires `expectedTaskId` and exposes optional `changes[].expectedVersion`. Normalization returns that input unchanged. Both schema shapes were observed. See [projection and normalization](../../../convex/domain/sourcesAgent.ts#L280). |
| Established Framing v20 `eventBasis` | The field can be omitted or supplied as `{ "kind": "unresolved_event" }`. Its description asks to record evidence or preserve unresolved interpretations. | Carry-forward requires an unchanged saved `unresolved_event` program. A minimal basis over a saved historical `open` revision is refused by the [runtime guard](../../../convex/domain/framingCore.ts#L412) and covered by an integration test. In the full unresolved branch, omitting the activity excerpt requires an unchanged scope. Where carry-forward applies, it also requires a saved anchor. See [activity validation](../../../convex/domain/framingProvenance.ts#L619). |
| Framing v20 `candidateIds` and `candidates[]` | Question membership is optional and described in the context of unresolved candidates. Candidate ID and label are strings. | The runtime refuses membership when there is no unresolved candidate event. Candidate IDs must be unique and nonblank. Labels must identify specific events rather than repeat the ambiguous phrase. The v20 tests cover valid shared membership and combined refusals. See [membership guard](../../../convex/domain/framingCore.ts#L595) and [candidate validation](../../../convex/domain/framingProvenance.ts#L1105). |

### 5. Tool prose and mission instructions already carry some missing field guidance

Pi installs the selected tools and renders the current state and definition instructions into the same request. The [native section renderer](../../../convex/integrations/piMission.ts#L626) and [technical contract](../../../context/TECH.md#instructions-and-domain-projections) own this distinction.

| Fields | Where the guidance reaches the model | Runtime authority |
| --- | --- | --- |
| Workbench `search_public_context.focus` and multi-message `messageId` outside `adjust_framing` | Method prose explains the dossier default, targeted overrides and selection of an active message. The enum has no description and the ID has generic table text. | Workbench projects the focus and verifies that the selected ID belongs to the active `conversationInstructions.messages`. A single active message is bound automatically. |
| `transmit_source_request.target` | Its tool prose distinguishes an observed existing need and a distinct need serving an identifiable fixed question. The union fields are structural. | [Workbench operation contracts](../../../convex/domain/workbenchContracts.ts#L248) and execution bind the target to the dossier. |
| Sources `discover_sources_for_need.focus` and `submit_completion.needs[].readRequestIds` | Discovery tool prose explains the launch preset default. The completion method names saved-material reads relevant to the specific need and excludes other receipt families. The emitted field guidance is an enum or generic ID annotation. | [Coverage default](../../../convex/domain/sources.ts#L409) and [Sources completion adoption](../../../convex/domain/sourcesAgent.ts#L815) enforce the selected preset and evidence requirements. |
| Shared documentary `reference`, `query`, and `continuation` | Search and read tool prose describes issued references and same-query continuation. The fields are strings in the referenced Workbench, Sources and inspection schemas. | [Documentary reference parsing and operation dispatch](../../../convex/domain/savedMaterialOperations.ts#L161) govern the scope and reference types. |

### 6. An emitted description changes both native tool-set identity and profile lookup

```text
Agent projection → serialized inputs → tool-set digest ← current Pi transcript tools
                         └─ with route, method, result contracts and version → input-profile key
Pinned definition and fresh snapshot → invocation admission → retained request and dispatch checks
```

`modelToolSetKey` hashes stable JSON of sorted tool names, descriptions and parameters after dropping top-level SDK metadata. `piInputProfileKey` additionally incorporates instructions, rendering, result contracts, definition version and route settings. Changing only an emitted description changed both keys in an offline probe. The tool digest matched the digest over Pi metadata. A profile lookup against only the old key returned `model_input_profile_unavailable` for the changed schema. The [profile builder](../../../convex/integrations/piModelProfiles.ts#L173) measures requests before network dispatch. Runtime looks up configured profiles or bundled current and retained profiles, then adds escaped input bytes. See [identity and lookup](../../../convex/integrations/modelInput.ts#L357).

[Invocation admission](../../../convex/execution/invocationLifecycle.ts#L581) resolves the pinned definition and recomputes the projection using fresh context. It compares input, tool set, instructions and serializer identity and, for native conversations, delivery IDs and control sequence. Mismatches return `native_input_changed`. [Dispatch and recovery](../../../convex/integrations/piMission.ts#L1043) use the retained request and response evidence. An undispatched invocation with stale preparation can be retired for re-preparation. A dispatch with unknown outcome remains fenced.

## Tests and Checks

- Ran five focused Vitest files covering [schema metadata and nested IDs](../../../src/__tests__/convex/integrations/model-input-nested-ids.test.ts), [one-shot request shape and validation](../../../src/__tests__/convex/integrations/documentary-control-transport.test.ts), [profile identity](../../../src/__tests__/convex/execution/native-profile-identity.test.ts), [native admission](../../../src/__tests__/convex/execution/conversation-capacity.test.ts), and [Framing completion](../../../src/__tests__/convex/execution/workbench-framing-completion.test.ts). All 50 tests passed.
- Ran `pnpm exec vitest run src/__tests__/convex/execution/workbench-framing-attribution.test.ts -t v20`. Four tests passed and the filter excluded 47. The tests cover corrected persistence, shared membership, combined refusals, and rejection of carry-forward from historical `open`.
- Ran `pnpm exec vitest run src/__tests__/convex/execution/pi-input-capacity.test.ts -t 'native required-input profiles match|baseline profile carry-forward|offline input sizing prefers|profile regeneration retains'`. Four tests passed and the filter excluded nine. The cases cover offline SDK calibration and byte comparison, lookup order, and retained profile regeneration under the pinned SDK tuple.
- Inspected [retained framing projections](../../../src/__tests__/convex/execution/workbench-framing-projection.test.ts), [native completion](../../../src/__tests__/convex/execution/pi-native-transport-completion.test.ts), [native request shapes](../../../src/__tests__/convex/execution/workbench-native-interface.test.ts), [shared context validation](../../../src/__tests__/convex/execution/shared-context-projection.test.ts), and [result contracts](../../../src/__tests__/convex/execution/operation-result-contracts.test.ts). These cover retained schema shapes, valid and invalid arguments, response correction, instruction mismatch, and result validation. The native request tests inspected do not assert exact v20 field-description text. The Bun request probe covers that boundary in this audit.

## Code References

- **Native registration and transport.** [Catalog](../../../convex/execution/agentCatalog.ts), [projection](../../../convex/execution/agentDefinition.ts#L275), [serializer and identity](../../../convex/integrations/modelInput.ts), [Pi adapter](../../../convex/integrations/piModelAdapter.ts) and [profile calibration](../../../convex/integrations/piModelProfiles.ts).
- **Domain declarations and checks.** [Workbench projections](../../../convex/domain/workbenchAgent.ts), [Sources contracts](../../../convex/domain/sourcesContracts.ts), [shared acquisition declaration](../../../convex/domain/savedMaterialAgentOperations.ts#L37), [documentary search and read](../../../convex/domain/savedMaterialOperationResults.ts#L156) and [inspection bindings](../../../convex/domain/savedMaterialInspection.ts).
- **Other request paths.** [Qualification reviewer](../../../scripts/evaluations/workbench-browser/campaign-review.ts#L1597), [source-selection ToolLoopAgent](../../../scripts/evaluations/source-selection/sources-approach-runner.ts#L397), [comparison schema](../../../scripts/evaluations/source-selection/compare.ts#L213), [quality-study schema](../../../scripts/evaluations/source-selection/source-quality-study.ts#L381), [documentary output schema](../../../convex/integrations/documentaryControl.ts#L84) and [AI SDK output adapter](../../../convex/integrations/modelTransport.ts#L975).

## Open Questions

The inspected code and offline results establish serialization, dispatch preparation and the noted validation boundaries. The effect of putting existing prose directly into schema fields on real model behavior remains unmeasured. The reported shared serializer edge cases have no current catalog caller, so the audit did not exercise them through a persisted mission.

## Independent System Design Checks

- **Workbench v20 identity.** For the same established, single-message snapshot, Oracle measured tool-set digest prefixes `8118c0be` at the recorded commit and `73ecbf39` with the working-tree annotations. The working tree also switches the v20 method package from `research-methods-v11` to `research-methods-v12`. It retains 162 former profile keys. Definition lookup still selects by ID and version. Neither the retained key count nor these probes establish which persisted conversations must resume each declaration. [Definition selection](../../../convex/execution/agentCatalog.ts#L224) · [V20 declaration](../../../convex/domain/workbenchAgent.ts#L1369).
- **Sources qualification profiles and argument guidance.** Oracle stopped the production configured-profile path after enumerating 668 keys for a test route. It included `observed_v1` and omitted the unmarked shape that bundled calibration covers. The installed adapter serialized both shapes offline with zero fetches. The legacy qualification guards require the current task ID or `null`; a correction must supply the observed contribution version and an addition must omit it. The tool description and retained method both promise version binding. [Configured profiles](../../../convex/integrations/piModelProfiles.ts#L173) · [Bundled profiles](../../../src/__tests__/convex/execution/pi-input-capacity.test.ts#L299) · [Qualification guards](../../../convex/domain/sources.ts#L476).
- **Versioned Sources capabilities and serializer limits.** The current version predicates choose the legacy documentary binding and disable scoped examination for the version following v10. The snapshot also gates omission of question rationale on v10. An offline serializer probe found that a number-accepting `z.custom` at a canonical ID position was emitted as a string. An authored `z.number()` paired with `v.string()` was emitted as a number. Authored and canonical input parity therefore needs a targeted assertion in addition to ID conversion checks. [Sources version predicates](../../../convex/domain/savedMaterialOperations.ts#L309) · [Snapshot](../../../convex/domain/sourcesAgent.ts#L605) · [Conversion](../../../convex/integrations/modelInput.ts#L211).

## Independent Program Design Checks

- **ID branch identity.** The code reviewer reversed two authored union branches with distinct literal discriminants. The current converter assigned each branch the other branch's canonical ID table by position. The installed Zod adapter emits a nullable ID before null even when the canonical order is inverted. Oracle confirmed that a named ID can currently serialize through a local draft-7 reference, including with `reused: "inline"`. Authored metadata can also emit the same JSON keyword as an internal marker. Both reviewers reproduced marker propagation on ordinary reused nodes. The code reviewer verified that passing `z.core.$ZodType` as the helper type argument permits the ID-kind check under the installed TypeScript compiler. [Serializer](../../../convex/integrations/modelInput.ts#L211).
- **Historical Workbench evidence.** Oracle measured an identical tool digest prefix `52ac6b8e7f01` after fixation for the two known v20 revisions, when `adjust_framing` is unavailable. Their instruction digest prefixes were `b0621bab454a` and `ee7411028818`. A fixed turn therefore needs instruction or package evidence to distinguish the revisions. This is a request-construction observation. The actual admission inventory remains open. [Variant selection](../../../convex/domain/workbenchAgent.ts#L659) · [Prepared invocation evidence](../../../convex/execution/invocationLifecycle.ts#L681).
- **Profile coverage.** Oracle counted six Sources versions with both qualification projections and twelve corresponding bundled simulation keys. None of those definitions supplies `nativeToolSets` today. An additive catalog can keep both the catalog revision and its readiness stamp. The code reviewer confirmed that projections differing only in `.describe()` can produce identical raw object JSON and distinct native tool-set and profile keys. Configured availability therefore needs verification by full serialized tool set, route and effort. [Current bundled check](../../../src/__tests__/convex/execution/pi-input-capacity.test.ts#L391) · [Additive catalog revision](../../../convex/integrations/modelRouting.ts#L33) · [Configured refresh](../../../convex/modelConfigurationActions.ts#L361).
- **Replay and guidance.** The real Sources conflict diagnostic receives a code and gives the same guidance for both snapshots, including deferred feedback. Neither hook call supplies the snapshot. The Framing write permits omission for an unchanged unresolved program or a confirmed analyst choice under unchanged scope, with a separate required-basis guard for native scope changes. The reviewers inspected the recovery paths and did not run a durable replay or a complete calibration. [Diagnostic interface](../../../convex/execution/agentDefinition.ts#L126) · [Deferred feedback](../../../convex/integrations/piMission.ts#L423) · [Framing carry-forward](../../../convex/domain/framingCore.ts#L454) · [Required-basis guard](../../../convex/domain/framingCore.ts#L582).
