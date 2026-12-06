---
type: design-tdd
repos:
  - identifier: agentic-resilience-workbench-proto
    sha: "769e0239e2515978cb5d1640b00297beeeb57ff4"
flow: tdd
status: approved
approvals:
  system-design: approved
  program-design: approved
---

# Technical Design for Tool Schema Descriptions

The [request](01-request-tool-schema-descriptions.md) and [repository-wide research](03-research-tool-schema-descriptions.md) define the starting point. This document follows the recorded commit and the Framing working-tree changes described in the research.

## System Design

### One shared path carries authored descriptions to native requests

The default operation projection currently drops `inputZodSchema`. Framing v20 reaches the same serializer through a custom projection and already preserves descriptions on ordinary fields and matching IDs. The default will carry authored schemas too. A state-specific projection will supply the model schema for its selected argument shape. [Projection](../../../convex/execution/agentDefinition.ts#L275) · [Framing model schema](../../../convex/domain/framingModelSchema.ts).

```mermaid
flowchart LR
    D[Versioned operation and state] --> P[Default or state-specific projection]
    P --> S[Serialized model schema]
    S --> R[Pi request]
    S --> I[Tool-set digest and input profile]
    R --> T[Returned tool arguments]
    T --> V[Normalize and validate against Convex contract]
    V --> A[Existing authority and adoption checks]
```

The authored schema must describe the arguments the selected projection accepts before normalization. Compare their shapes in tests when a projection supplies an authored schema. Convex remains the authority for ID membership and business rules. The shared serializer preserves the root description and strict object validation, renders nullable IDs as string-or-null, and visits every occurrence of a shared ID schema. Only recognized ID nodes can stand in for canonical IDs. A custom non-ID node or an unmatched canonical ID position fails explicitly. Authored ID text takes precedence, and fallback text identifies the paired canonical table. Caching one authored object against a validator must give the same result regardless of which other validator was used first. [Serializer and cache](../../../convex/integrations/modelInput.ts#L211).

### The selected mission explains the arguments its runtime accepts

| Case | Model-visible guidance in the corrected binding | Runtime authority |
| --- | --- | --- |
| Sources acquisition | Use an issued source, refresh, or observed destination reference that the mission can acquire. | Sources resolves the reference under the dossier and mission fences. Workbench continues to authorize an exact analyst URL through its own resolver. [Acquisition](../../../convex/domain/documentaryAccess.ts#L105). |
| Documentary qualification | New snapshots carry `observed_v1`. In this shape the caller omits the two version fields and the harness fills them from observed state. In the unmarked shape, supply `expectedTaskId` as the observed task ID or `null` for the first qualification. Supply the observed `expectedVersion` when correcting a contribution and omit it when adding one. | The pinned snapshot selects the argument shape and normalization. Apply the same distinction to tool guidance, method instructions and correction feedback in the corrected binding. Preserve explicit refusals for missing observations and unknown markers. [Sources projection](../../../convex/domain/sourcesAgent.ts#L280) · [Task version](../../../convex/sourcesMission.ts#L458) · [Contribution version](../../../convex/domain/sources.ts#L476). |
| Framing unresolved event | An omitted basis or minimal `{ kind: "unresolved_event" }` can repeat a saved unresolved program with nonblank scope and identical content. Omitting the basis can also retain a confirmed analyst choice with unchanged scope. A native scope change requires an explicit basis. A full unresolved basis can carry forward a saved activity excerpt under unchanged scope where the existing guard permits it. Omit `candidateIds` for ordinary framing and common questions. | Candidate IDs must be nonblank and unique. A supplied membership must be nonempty, distinct and identify known candidates. Candidate labels must be nonblank and cannot contain the ambiguous phrase, ignoring case. Naming a specific workflow event remains a semantic instruction. [Confirmed choice](../../../convex/domain/framingCore.ts#L359) · [Minimal basis](../../../convex/domain/framingCore.ts#L412) · [Scope check](../../../convex/domain/framingCore.ts#L582) · [Activity excerpt](../../../convex/domain/framingProvenance.ts#L619) · [Candidates](../../../convex/domain/framingProvenance.ts#L1105). |

### The same pinned binding renders the same request on resume

Newly pinned bindings carry changed declarations. Existing pinned definitions and admitted snapshots retain their original declarations and historical qualification behavior. The new Sources binding inherits v10's authority, referenced documentary operations, scoped examination, result contracts, compact framing-question projection and native completion. Compare these capabilities against v10 because the current version predicates otherwise select legacy documentary behavior for an unknown version. [Sources documentary binding](../../../convex/domain/savedMaterialOperations.ts#L309) · [Sources framing snapshot](../../../convex/domain/sourcesAgent.ts#L605) · [Authority registry](../../../convex/execution/agentAuthorityCatalog.ts#L173).

**Workbench v20 baseline must be established before publishing another binding.** The commit and working tree give the same established single-message state two digests under `workbench_v1` v20. A retained profile entry cannot select between them. Use admission and request evidence from the relevant environment to identify each declaration that must remain executable, then freeze its four framing variants. If both v20 declarations must resume, existing version selection cannot route them on its own. Use an immutable discriminator backed by an admitted declaration or transcript fingerprint, subject to an explicit compatibility decision before changing routing or persisted state. Preserve the existing refusal path where identity cannot be established. Archived request evidence remains readable. This baseline check gates the affected Workbench binding and profile release. [Definition selection](../../../convex/execution/agentCatalog.ts#L224) · [Admission](../../../convex/execution/invocationLifecycle.ts#L581).

### Both profile stores cover the same admitted variants

Use the same definition-owned variant enumeration for bundled simulation calibration and configured-model preparation. Include Sources with `observed_v1` and the unmarked retained shape where it is supported. Calibrate through installed Pi before network dispatch. Preserve historical keys in both stores. Register new bindings before selecting them for new missions, refresh the applicable configured routes through the existing paginated action, and verify their exact keys before changing the defaults. An additive catalog can keep its revision and its ready flag. [Configured calibration](../../../convex/integrations/piModelProfiles.ts#L173) · [Bundled calibration](../../../src/__tests__/convex/execution/pi-input-capacity.test.ts#L299) · [Lookup](../../../convex/integrations/modelInput.ts#L444) · [Additive catalog metadata](../../../convex/integrations/modelRouting.ts#L33) · [Refresh action](../../../convex/modelConfigurationActions.ts#L361).

### Acceptance is observable at the request and runtime boundaries

Use the installed Pi adapter with a fetch guard to verify exact descriptions and argument shapes. Exercise strict root validation, nullable IDs, every repeated ID occurrence, cache isolation in both fill orders and refusal of unsupported ID pairings. Exercise Sources and Framing through real domain boundaries. Check request parameters and digests against a pre-change fixture independent of regenerated profile files. Verify profile coverage in both stores. Exercise stale preparation before dispatch, adoption of a retained reply once against its admitted snapshot, and a dispatch of unknown outcome that stays fenced. These checks establish the wire contract, runtime behavior and compatibility offline. Model interpretation requires separate live evidence. [Dispatch recovery](../../../convex/integrations/piMission.ts#L1043) · [Retained response adoption](../../../convex/execution/invocationResponseAdoption.ts#L612).

## Program Design

The user approved the system design with the Workbench v20 baseline gate, then approved the program design after the independent reviews and revisions.

### Resolve Convex IDs against the emitted JSON Schema

Keep `agentToolSchemas` responsible for selecting the projection. Forward `inputZodSchema` from the default operation, just as it is already forwarded from a selected projection. Keep `agentOperationInputSchema` responsible for schema construction, caching and strict argument parsing. Hide the conversion mechanics inside [modelInput.ts](../../../convex/integrations/modelInput.ts#L211).

```text
agentOperationInputSchema(operation)
  canonical validator + optional authored Zod object → cached schema
  strict Zod object → draft-7 with temporary markers on recognized ID nodes
  canonical ID paths + emitted schema → resolve each marked occurrence
  preserve authored text, otherwise add canonical table guidance
  remove the markers, keep the root description, return the AI SDK schema
```

The Zod override uses `zodToConvex<z.core.$ZodType>` to recognize ID nodes with the installed helper types. It marks an ID independently of the callback's path. Reserve the temporary JSON keyword in this converter and reject authored metadata using that keyword. Use structural path segments to pair the emitted `properties` and `items` with their canonical counterparts. In a nullable pair, match the null branch by type. In a general union, verify branch shapes and distinguishable literal discriminants before assigning any ID, including when order differs. Reject any incompatible or ambiguous pairing. Keep the existing wire representation and clearly refuse unsupported ID-backed union forms when there is no proven correspondence.

Inline ordinary reused nodes. Follow the local draft-7 `#/definitions/…` references emitted for named ID schemas. Keep their wire references and bind each use before removing markers. A shared definition can receive one description when all its uses agree. Conflicting fallback text or unsupported references fail explicitly. Fail if any expected ID position is unmatched or any marker remains in the returned schema. Carry the root description onto the strict schema. Keep the Convex-only cache keyed by canonical validator and the authored cache keyed by the `(canonical validator, authored object)` pair.

Offline probes confirmed marker propagation across direct, optional, nullable and array ID occurrences. They also exposed the named-reference and union-order cases. Preserve ordinary output, including parameter order for retained request fixtures. [Current converter](../../../convex/integrations/modelInput.ts#L211).

### Keep guidance and normalization next to the operation

- **Sources.** Extend the existing `modelOperation` and qualification selector in [sourcesAgent.ts](../../../convex/domain/sourcesAgent.ts#L280). Use the same selected shape for schema, normalization and tool guidance. Put version-field details in the projected tool. In the new binding, make the common method and diagnostic refer to the fields exposed by that tool and to fresh observations after a conflict. `operationDiagnostic` takes only a code, and both immediate and deferred delivery keep that interface. Give Sources acquisition its own reference wording. Preserve historical text. Compare the successor with v10 through the [authority registry](../../../convex/execution/agentAuthorityCatalog.ts#L173), documentary predicates, framing projection and native completion.
- **Workbench.** Extend the four [framing projections](../../../convex/domain/framingModelSchema.ts) under the successor's binding after establishing the v20 baseline. Freeze the admitted parameters, root and phase instructions and method package, including the v11/v12 skill package distinction. Capture an established editable turn and a fixed turn as well as the four framing variants. After fixation the two known v20 tool digests match, so use admitted instruction and package evidence to distinguish them when needed. Preserve Framing guards and their versioned capabilities. The concurrent chronology correction keeps its existing owner and release decision. [Version capabilities](../../../convex/domain/framingContracts.ts#L260) · [Admission evidence](../../../convex/execution/invocationLifecycle.ts#L681).
- **Profile calibration.** Reuse `AgentDefinition.nativeToolSets` for both variant shapes in Sources versions 4, 5, 6, 7, 9, 10 and the successor. Build those sets through the runtime operation projection. Derive expected complete tool sets independently from representative admission snapshots. Deduplicate and compare the serialized tool-set and profile keys, with the applicable route and effort, in both calibration paths. Registration and default selection are separate release steps. Refresh the exact keys for configured current and pinned revisions, then switch defaults after coverage is verified. [Variant hook](../../../convex/execution/agentDefinition.ts#L104) · [Configured consumer](../../../convex/integrations/piModelProfiles.ts#L173) · [Bundled comparison](../../../src/__tests__/convex/execution/pi-input-capacity.test.ts#L391).

### Define regression tests at the boundaries that can fail

| Boundary | Test-first evidence |
| --- | --- |
| Operation declaration to Pi parameters | Use one direct-operation fixture for field loss and one explicit-projection fixture for root loss. Assert exact descriptions in prepared Pi parameters, plus independent shape expectations from the pre-normalization Convex projection. Assert `additionalProperties: false` and reject an unknown key in the AI SDK parser. Check the real Pi return path rejects the bad arguments without an effect. |
| Serializer | Use the real converter for both nullable orders, reused ID nodes and a named local reference. Exercise a reordered union with distinguishable branches and reject an incompatible pairing. Use fresh pairs for both cache fill orders. Cover non-ID custom nodes, a missing ID marker and metadata attempting to use the private keyword. Assert emitted parameters contain no markers. |
| Sources and Framing | For Sources, compare issued acquisition with raw URL refusal, both qualification version rules, immediate and deferred conflict feedback, unavailable observations and an unknown marker. Compare successor capabilities with v10. For Framing, check four wire shapes, both unchanged unresolved repeat forms, confirmed-choice omission and changed-scope refusal, the full-basis anchor guard and candidate membership on the write boundary. Assert the resulting or preserved revision. |
| Profiles and recovery | Freeze retained request bytes, tool digests and instruction evidence before editing. From runtime-derived tool sets, require exact keys in both stores and demonstrate that an omitted variant fails verification. Show missing configured keys fail with `model_input_profile_unavailable` even under a ready stamp, then resolve after the existing paginated refresh, including a pinned model revision. Retire a stale undispatched preparation. Adopt a retained unmarked response once after current state becomes marked, comparing the invocation, receipt and effect and observing no new dispatch. Keep an unknown dispatch fenced. |

Use `RED → GREEN` for reproduced defects and characterization tests for retained behavior. Start with the model-input, Sources and Framing suites and the existing profile and recovery tests. Run calibration with its provider-dispatch guard. New binding and configuration readiness must be verified before a deployment decision.

## Patterns to Follow

- [Framing model schema](../../../convex/domain/framingModelSchema.ts) carries author-written descriptions through state-specific projections. The canonical Convex argument contract remains the runtime validation authority. [Tool input contract](../../../context/TECH.md#tool-inputs-and-framing-authority).
- [Native input identity](../../../src/__tests__/convex/execution/native-profile-identity.test.ts) verifies retained request identity. [Input capacity tests](../../../src/__tests__/convex/execution/pi-input-capacity.test.ts) exercise offline profile calibration and retained lookup.

## Scope

The user selected the full reproduced-defect scope. It covers the default projection, root descriptions, nullable IDs, repeated occurrences of one Zod ID schema, cache isolation, and the active Sources and Framing guidance discrepancies. Guidance already carried by the same invocation stays with its existing owner. Evaluation tools and structured outputs remain governed by their own adapters. [Research findings](03-research-tool-schema-descriptions.md#detailed-findings).

The correction preserves existing operation authority and admission policy. Any persisted compatibility change revealed by the v20 baseline check requires a separate decision. This design concerns offline implementation and verification.

## Independent System Review

Oracle returned `BLOCK` on the first draft. The revised system design records the v20 baseline gate, covers both profile stores, preserves Sources v10 capabilities, and aligns qualification guidance with normalization and validation. It also specifies the serializer's limits, distinguishes the Framing carry-forward cases, and requires retained request fixtures independent of profile regeneration. The review confirmed the acquisition boundary. The v20 admission inventory is still open. [Review evidence](03-research-tool-schema-descriptions.md#independent-system-design-checks).

## Independent Program Review

Oracle returned `BLOCK` for named ID references, v20 declaration identity after fixation, and configured profile activation. The code reviewer returned `REQUEST CHANGES` for union pairing, Sources feedback, calibration coverage and Framing omission, with narrower findings on test isolation and installed helper types. Those findings are incorporated above. The reviewers exercised the current exports and installed converter offline. Implemented regressions, full calibration and retained recovery still require execution. [Review evidence](03-research-tool-schema-descriptions.md#independent-program-design-checks).
