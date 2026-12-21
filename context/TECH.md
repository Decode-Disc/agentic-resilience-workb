# Technical Contract

## Authority and Boundaries

This document owns architecture, persistence, workflow, provenance, providers, and security. [PRODUCT.md](../PRODUCT.md) owns analyst behavior and acceptance; [AGENTS.md](../AGENTS.md), development and verification; the [roadmap](../docs/ROADMAP.md), delivery evidence and activation. Unfinished contracts remain requirements, not delivery claims; ADRs preserve rationale without adding obligations. This document is not a code or test index.

TanStack Start owns web/SSR with strict TypeScript, React, and shadcn. Convex owns domain policy, persistence, reactivity, artifacts, audit, and quotas. Pi Durable owns new agent mission loops and technical checkpoints on Convex storage and scheduling. A version-scoped Pi Durable patch (under `patches/`) lets an interrupted request resume only when the Research partner finds a response retained for the exact task attempt, and preserves an active tool round when a passive control receipt follows its tool result; remove it when the installed Pi SDK preserves both contracts. Convex Workflow retains documentary/research orchestration, human waits, and pinned historical agent executions. Pi native transport and Vercel AI SDK adapters share admission and accounting boundaries. Retrieval uses native Convex search; optional hosted embeddings add no state owner.

Separate domain records, persistence, orchestration, acquisition/normalization, model routing, analytical policy, and UI projections. Keep evidence policy out of UI/SSR, and keep provider types/model identifiers behind adapters and configuration. CIK is the canonical company identity; mutable tickers, names, exchanges, and provider metadata never identify retries, associations, or duplicates outside deterministic fixtures.

Pi replaces new agent execution machinery rather than adding a second business workflow engine. The baseline excludes PostgreSQL, separate object storage, and custom realtime transport; Eve or Vercel Workflow require demonstrated need and an explicit decision. Vercel Hobby is acceptable only within verified limits; routes, credentials, resource settings, showcase identity, and deployment URLs remain configuration.

### Domain terms in code

The [glossary](GLOSSARY.md) owns domain vocabulary. Code identifiers, stored records and parts of this document still use earlier names; keep these identifiers unless a dedicated rename changes them together with their stored records and agent definition versions.

| Glossary term | Earlier name and code identifiers |
| --- | --- |
| Dossier | run; `researchRuns` table, `runId`, route parameter `$runId` |
| Research request | research angle, research question in the Overview stage panel; stored `researchAngle` on the dossier. The research context projection also returns a computed `researchAngle` that holds the framed program, not the request |
| Framed questions | dimensions; `researchPlanQuestions`, `dimensionKeys` |
| Research partner | Workbench, Workbench Agent; agent id `workbench`, definition id `workbench_v1` |
| Source researcher | Sources, Sources Agent; agent id `sources`, definition id `sources_v1` |
| Investigator, Synthesist | Investigation Agent, Synthesis Agent; agent ids `investigation`, `synthesis` |
| Source preparation | Sources mission or phase, documentary preparation; protocol `sources_mission_v1`, `sourcesMission`, `sourcesEnvelope`, `sourcesPhase`, `sources_coverage_v1` |
| Document | source; `sources` table and `sourceId`, which identify documents, not their producers |
| Assertion | claim; `claims`, `claimEvidence`, `claimDimensionLinks` (Claim class values match the glossary) |
| Reply | turn; `agentConversationTurns`, `turnId`, `activeTurnId`. Execution-loop counters such as `noProgressTurns` count model turns and keep that meaning |
| Forwarded request | instruction, transmitted request; operation `transmit_source_request`, `workbenchInstructions` table. `instructionVersion` is the prompt version and keeps that meaning |
| Search result | candidate, lead (avoided terms); `searchResults` on discovery results and in Source researcher activeWork. Framing event candidates and qualification `candidateHash` are other concepts and keep their names |
| Restriction | documentary objection (avoided term); stored and projected as `restrictions` / `restrictionCount`; targeted-check set projected as `checkRestrictions` |
| Unperformed work | unfinished work (avoided term); stored and projected as `unperformed`, summarized to the Research partner as `unperformedCount` |
| Follow-up search round | documentary complement; phase `investigation_complement`, `complementSearches` |

### Local development

`package.json` pins pnpm and Node.js and `.node-version` must match for CI; the supply-chain settings in `pnpm-workspace.yaml` are part of the dependency policy and are not bypassed. Convex CLI 1.51.0 carries a version-scoped pnpm patch for [upstream issue 635](https://github.com/convex/convex-backend/issues/635) so activity-reporting errors warn without stopping the local backend. The standalone preview service in `services/playwright-browser/` is npm-managed by its own lockfile; do not synchronize it with pnpm.

Worktrees use isolated native configuration and instance identities. Fixed ports are reserved per worktree; startup never silently picks another port on conflict. Invoke the Convex CLI through `pnpm convex:dev`, which pins the reserved ports; a directly configured deployment with different ports is refused until `pnpm dev:repair` adopts it after checking live listeners and other worktrees' claims. `pnpm dev:bootstrap` prepares a linked worktree's deployment idempotently: it creates the native deployment on the reserved ports, then, once `pnpm convex:dev` serves it, installs only missing auth keys, worktree-owned invitation material and the provider settings copied from the main checkout's `.env.local`, reporting setting names but never values.

For worker-protocol edits under a watcher, hold Pi worker admission (`pnpm convex:sync --url http://127.0.0.1:<port> --hold`), verify and publish while held (requiring zero active writer markers and zero live leases), then `--release`. `--recover` while held fences only expired leases whose mission, generation, and writer still match active markers, without provider calls or an automatic release.

## AI Use and Deterministic Execution

Model assistance serves explicitly defined phases (including pre-acquisition framing or query planning) with stated purpose, expected output, and semantic justification. Keep reliable lookups, validation, counts, transitions, and formatting deterministic. All dispatch follows [provider boundaries](#provider-boundaries) and [cumulative accounting](#context-recovery-and-resource-accounting); code authorizes work, never a model deciding whether routine work needs AI. Pre-acquisition hypotheses establish no company facts, cannot start Source preparation/Investigation before Start research, and preserve [implementation transition](#implementation-transition) controls.

## Agentic Missions and Shared Operations

The Research partner is the analyst's conversational teammate coordinating dossier requests through [its conversation contract](#research-partner-conversation-steering-and-instructions); the Source researcher conducts documentary inquiry; Investigation contributes assertions and investigates framed questions; Synthesis connects retained appraisals. Agents act from mission start without a risk-trigger prerequisite and use the shared harness over domain-owned operations (input/result schemas, validation, policy, versions, persistence, effects, reuse, and dependencies). Server context grants authority; model arguments cannot.

| Business operation | Domain responsibility | Agent exposure |
| --- | --- | --- |
| Consult mission state | Dossier and preparation | All roles (scoped) |
| Search available material | Documentary material | All roles (scoped) |
| Read in context | Documentary material | All roles (scoped) |
| Verify public context for framing | Framing | Research partner pre-Start |
| Adjust proposed framing | Framing | Research partner pre-Start |
| Transmit a forwarded request | Workflow | Research partner |
| Pause or resume research | Workflow | Research partner on analyst request |
| Discover sources for a need | Source preparation | Source researcher |
| Make a source consultable | Source preparation | Source researcher |
| Submit documentary qualification | Source preparation | Source researcher |
| Request a targeted documentary check | Source preparation | Source researcher |
| Contribute to the inventory | Shared inventory | Investigation |
| Request a follow-up search round | Workflow | Investigation |
| Submit appraisals | Investigation | Investigation |
| Request analytical re-examination | Workflow | Synthesis |
| Submit synthesis | Synthesis | Synthesis |

Consultable sources require an authorized search result or observed link with recorded origin and retained destination bytes; URLs or labels establish neither reading nor qualification.

### Shared Execution Structure

| Code boundary | Single responsibility owner |
| --- | --- |
| `convex/execution/` | Shared contracts, mission lifecycle, operation requests/outcomes, suspension/continuation, progress diagnostics, causal traces, Pi Durable missions, and retained Workflow drivers. |
| Static versioned agent definitions | Instructions, context construction, allowed operation refs, result/completion criteria (`AgentDefinition` contract without modifying the executor driver). |
| Existing domains and integrations | Business operations, semantic criteria, artifact models, acquisition, provider adapters, attempt receipts, cumulative accounting. |

Definitions declare `research-slot` or `conversation-turn` scope, closed operation effect kinds (`pure query`, `atomic domain effect`, `durable action`, `child delegation`), and immutable `inputJson` completion callbacks. Only registered atomic-effect callbacks receive a mutation context, and a framing write rolls back with its effect receipt when the operation fails. Durable operations declare either an inline `execute` callback or a trusted static `scheduledAction`; the operation claim authorizes and schedules the action atomically with the request's waiting reference and job ownership, and each scheduled epoch has one start whose callbacks must present that epoch. A scheduled action either recovers its retained model response or reports a lost result unavailable, so a failed search or reading never blocks its mission. A verified safe provider wait lets the pause boundary release the execution slot while preserving the request and its unsettled receipts.

A mission or conversation keeps the agent definition version it started with. In pre-production each `definitionId` keeps strictly one active supported version in code and new missions use that version; superseded versions, their prompts, predicates, skill packages and dedicated tests are deleted in the same PR that retires them. Version numbers may still bump on breaking changes so stored records of older versions refuse execution with `definition_version_conflict` while remaining readable. The [agent definition registry](../convex/execution/agentAuthorityCatalog.ts) owns the active version of each definition; any other version refuses execution while its stored records remain readable. Freezing several versions side by side applies only when a hosted deployment still has in-flight missions pinned to them. Current definitions cover the Research partner, the Source researcher, saved-material inspection, and conversation/execution validation; `Investigation` and `Synthesis` bindings remain pending.

New agent missions use Pi Durable for generation/tool loops, checkpoints, technical logs, and automatic compaction; Convex retains persistence, wakeups, admission, accounting, adoption, and publication. Fenced leases track mission, generation, writer, and epoch, with duration and renewal set by the [resource policy](../convex/resourcePolicy.ts). A crash in the terminal tail reopens the mission strictly for closure, with bounded retries and permanent failure on exhaustion, and commits persist before in-memory projection updates.

Pi invocation admission, retained request staging, dispatch authorization, paid reservation, operation claims, and output retention before an invocation has a provider receipt require the active writer lease. Direct Research partner provider calls carry that lease from their operation claim to paid admission. Factual response and accounting retention use the existing generation and receipt authority so an expired writer can record the result of already-admitted work.

History continuations use issuer-scoped references bound to the adopted receipt, run, mission, generation, and instruction version; fabricated or foreign cursors receive recoverable refusals. Public history exposes each delivery's stable request key for Convex optimistic reconciliation; the UI keeps no second transcript store.

Every operation returns a closed object contract verified against database table IDs, as structured JSON rather than double-encoded strings. Documentary operations pass `sourceId` and `captureId`, never `sourceCaptureId` aliases. Domain completions may return structured correction feedback into compactable Pi history without replaying effects, refunding reservations, or invoking a second semantic controller.

Generated responses have no aggregate size rejection threshold: responses and results beyond the inline storage threshold use verified retained-text fragments, and published conversation bodies are adopted atomically by reference after current authority and completion checks, with one retained-text representation per message and no aggregate read/write fallback. The Source researcher's structured material is recomputed against current facts and matched by digest before its result reference is adopted. Preview size never rejects generation or final publication. Fragment and page sizes organize persistence and reading; model/provider capacity, cumulative grants, and actual platform limits still govern execution.

Tool dispatch is sequential (independent reads may run concurrently). Limits for notes, operation results, history pages, the cumulative dossier window and structured one-shot input are owned by the [resource policy](../convex/resourcePolicy.ts); non-progress counts and recovery reads remain diagnostic. See [Loop Prevention](#loop-prevention). Recoverable worker interruptions suspend framed runs with `execution_interrupted` (releasing the execution slot; public Resume reclaims it without replenishing budgets). Cancellation fences adoption immediately and schedules bounded cleanup.

### Accepted Native Conversation and Model Interface

Maintain one Pi conversation per dossier across Research partner replies while scoping authority, mission identity, and accounting per reply. Admit analyst messages as idempotent native submissions; keep queued messages outside active instructions until admitted, and reject stale adoption or publication when a steer lands mid-final-answer.

#### Tool inputs and framing authority

Project tool schemas from the canonical operation contracts and validate the exact received arguments before persistence; malformed JSON becomes a recoverable operation refusal that retains the original bytes. Where a domain capacity is documented in the resource policy, project its exact bounds into the tool JSON Schema from the canonical validator through one shared Zod helper instead of restating the number in each definition; those bounds are local admission checks, not provider generation guarantees. A unique active message binds automatically; several candidates require explicit references. An analyst instruction to preserve the whole program disables framing edits for that active reply only. Framing edits anchor to the active message's original receipt revision and are blocked when they would overwrite analyst-edited scope, question content or order, or deleted questions. Offered tools are filtered only for authority: an operation awaiting a producible prerequisite stays offered and refuses a premature call with a diagnostic naming the enabling step.

Every parameter of a tool offered to the model either carries a description of its meaning or rule, or is explicitly marked evident with the reason its name suffices; Convex identifiers, fixed literals and containers whose members are checked are exempt. The guidance is recorded once on the tool's input Zod schema through `guideToolParameters` (`convex/execution/toolParameterGuidance.ts`), including the native completion tool through `completionInputZodSchema`, and Zod composition preserves it across projections. A rule that governs one field belongs in that field's description, not in the tool description or the instructions. The registry-wide operation conformance suite refuses an undecided parameter, and an unknown guidance path fails at module load.

Before native generation dispatch, compare admitted message IDs and projected tool schemas against the transcript: each mismatch re-prepares once, and repeated consecutive mismatches stop explicitly with `native_preparation_stalled`.

#### Native commands and delivery

Typed `/pause` and `/resume` commands reuse the button mutations and checks atomically with zero model calls, generations or receipts. The Research partner requests approval through `request_approval` (never `control_research`) against the [approval catalogue](../convex/execution/approvalCatalog.ts): active dossier grants apply automatically, duplicates reuse the pending request, and card decisions sync passively as idempotent `approval_decision` exchanges without generating synthetic replies.

#### Completion and publication

Provisional analyst-facing prose streams through a fenced Pi preview read model; interrupted prose is archived without authorizing effects or exposing hidden reasoning or diagnostics. The Research partner converts final text replies to typed completions. Definitions whose binding in the [agent definition registry](../convex/execution/agentAuthorityCatalog.ts) declares `completionTransport: "native_tool"` (the current Source researcher, saved-material inspection and validation definitions) submit completion through the executor-owned `submit_completion` tool projected from `completionValidator`; it must be the sole call, and mixed or duplicate calls execute authorized sibling operations once and return `completion_must_be_sole_call`.

Before advisory review, the initial server-created framing delivery needs a saved program with a nonblank scope and at least one question while framing remains open and active instructions permit editing; a valid analyst draft satisfies this, and a missing program returns `framing_program_required` through the shared completion correction. Explicit preservation or control authority and later explanatory replies are exempt, and repeated non-progress, cancellation or exhausted capacity end through existing technical stops, never a successful framing reply. The check is structural: it does not establish economic usefulness or event relevance, and never invokes Start or reserves an analysis.

Control-only messages receive code-owned factual confirmations, and failed latest framing writes append explicit refusal receipts. Publication checks research-status claims against the frozen English `researchStatus` vocabulary (v1) and triggers a bounded contextual correction on mismatch.

`adjust_framing` records its result with the effect. References belong in structured provenance fields; a copied documentary token in model-authored framing text is a field refusal. Publication resolves the last attempt in admission order and confirms the committed revision using its effect pin, so a later refusal or superseding edit stays distinct from an earlier successful save. A recorded citation can outlive access to its passage. The confirmation accompanies the model's explanation, and the optional consistency check receives the same facts.

#### Advisory response control

Optional and disabled by default; versioned `responseControlSettings` revisions and the [response-control contracts](../convex/domain/workbenchResponseControlContracts.ts) own the provisional thresholds (a high contradiction score requests correction; low final support shows a visible reserve). Eligible replies (after recorded operations or a changed dossier fact fingerprint; code-owned confirmations and unchanged-fact discussions are exempt) run `check_response_coherence` (hidden from model tools). A reply allows at most two semantic checks and one tool-free corrective generation, which never rewrites drafts or substitutes text. The private turn audit keeps raw requests, scores and receipts for admins; analyst views receive only public reserves.

#### Instructions and domain projections

Compose one autonomous method and a stable domain method once at the Pi root. The current Research partner definitions add trusted definition-owned phase instructions alongside the current domain section, and `separated_v1` separates `domain` observations, `mission`/`constraints` authority, `conversationInstructions` and `activeWork` references.

`domain/researchState` owns the compact current projection and the single analyst-facing Source preparation stop sentence (`settledAt` marks handoff, not stop onset). Control transitions and their code-owned confirmations use the same authority and lifecycle projection without evidence hydration, so missing captures or exhausted evidence-read capacity cannot roll back pause or interruption fencing; analytical consultation remains fail-closed. `researchControl` and `approvalCatalog` distinguish non-applicable control actions (`action_not_applicable`) from missing human prerequisites (`human_prerequisite_required`).

### Native task skills and dated observations

Application-owned skills live under `agent-skills/`, separate from developer skills; `pnpm agent-skills:sync` generates `convex/integrations/agentSkillPackages.json` from them (never edit it by hand) and `pnpm agent-skills:check` verifies it. Each definition that uses skills binds one immutable package in the [Research partner definitions](../convex/domain/workbenchAgent.ts) or the [Source researcher definitions](../convex/domain/sourcesAgent.ts); resumed work keeps the same method and annexes, and a missing resource fails explicitly without latest-version substitution. Resource consultation grants no documentary contribution, execution authority or additional allowance. See the [accepted design](../docs/brainstorming/question-led-workbench/2026-11-19-native-task-skills-and-document-dates.md).

Qualification-only comparison definitions that retain the previous inline methods require an active local fixture, the owning campaign lot and a declared scenario; ordinary dossiers or another campaign arm cannot admit them (`task_method_comparison_not_authorized`).

Document publication dates are distinct from event dates: structured dates retain their origin, unknowns stay `unknown` and conflicting indications are exposed. Extract only supported metadata or explicit document labels; a narrative mention is not a publication date. The source row owns append-only date evidence, which one reconciler projects into publication, filing and event dates across the Research partner and the Source researcher. Discovery evidence is untagged and read evidence identifies its capture. A public reading without a capture freezes its displayed dates and records its own observations separately for a later import. A confirmed SEC filing takes its filing date from the matching accession in the [SEC filing index](#sec-filing-index), and the date evidence cites the fetch record that supplied it (kept in persistence, left out of model input). Discovered SEC sources carry the same filing-date evidence. A report date extracted from the verified SEC filing body carries SEC provenance, a copy returned by Exa for that filing retains Exa provenance, and the same form label in a third-party article supplies no event date.

### Administrative Model Configuration

Convex owns the OpenRouter catalogue and per-agent model defaults; bootstrap seeds a default for unassigned agents without enabling paid routes. Admin catalogue updates claim a versioned preparation before fetching fixed OpenRouter endpoints, with no redirects. Routing derives options from descriptor metadata and effective effort and keeps zero automatic provider retries. Native serializer byte profiles are calibrated offline and indexed by instruction, schema, SDK and catalogue fingerprints; a stale profile blocks dispatch, and a Convex cron re-measures stale catalogs offline through the same refresh path as the administrator action (`refreshStaleProfiles` in `convex/modelConfigurationActions.ts`, registered in `convex/crons.ts`) under a fenced claim renewed after each pagination page, recording failures on the catalog without marking it prepared and reporting success only once the catalog is prepared; a manual administrator refresh transfers the claim, fencing out a stale automatic finisher; administrators can still refresh manually.

### Mission Lifecycle and Operation Handoffs

The agent catalogue selects the named current definition, or an authorized comparison binding, for new work; admission checks retained scope and identity before returning a replay. Native waits end once the worker finds their unrecoverable process dead, and at the latest at the mission deadline ([resource policy](../convex/resourcePolicy.ts)); the outcome is `unknown` until factual settlement. Child missions inherit the parent backend and stay strictly domain-granted. Atomic operations persist validated receipts and domain pins transactionally, and settlement rejects mismatched receipts. Mutations execute sequentially; completion drains outstanding native and child work before artifact validation.

<a id="sources-mission-and-prepared-material"></a>

### Source Preparation Mission and Prepared Material

Activated research launches require `sources_mission_v1`: the effective Source preparation envelope and a positive preparation window from the administrator-owned [deployment settings](../convex/deploymentSettings.ts), resolving to the [resource policy](../convex/resourcePolicy.ts) code defaults when no administrator value exists; each dossier freezes its envelope at Start and keeps it, with no legacy fallback. The envelope's `maxNeeds` bounds framing: excess question growth returns a recoverable `adjust_framing` refusal (`framing_question_capacity`), Start is disabled, and `sources_need_capacity` is the authoritative guard. [ADR-029](../docs/decisions/029-ground-workbench-framing-and-carry-coverage-through-handoffs.md) governs coverage and framing provenance.

Start pins the selected coverage preset with `sources_coverage_v1`. The Source researcher applies its expected focus when reserving discovery and freezes performed and unperformed searches at handoff. Attributed assessments retain their reading references. Search focus and publisher domain do not establish independence, and a handoff without evidence of an applied preset keeps that status unknown. Investigation determines which gaps justify a follow-up search round. Synthesis carries limits that affect the conclusion.

Preparation tracks needs, captures, work reservations, qualifications and frozen results (`aiTaskResults`). Qualifications and checks cite passages by read request and passage order, verified against capture and passage hashes, and quotations materialize exact contiguous bytes before the semantic check. The Source researcher operates through consultation of run state and prepared material, targeted discovery, saved-material search, contextual reading, acquisition, qualification submission and targeted checks. The model's completion declares each need's documentary gap: a stated gap or `none_identified` only for an examined need, or `not_examined` when no search or reading examined it; validation requires the declaration for any need without unperformed work, so a system settlement that marks every need unperformed declares nothing. A stated gap needs a successful nonblank search or an adopted contextual reading from the preparation in the assessing mission, with its immutable capture identity intact. The `none_identified` and `not_examined` declarations are checked against the same examination, where usable controlled material also counts as examination: a positive declaration without examination and `not_examined` after it are both refused. This establishes an examined basis, not whole-document absence; unrecovered failed or unperformed work remains unperformed. A lead left unread is unperformed work with its reason, never a documentary gap: the Source researcher reads a discovered lead useful to a need while allowance, context and time remain, and checks every analyst-supplied lead; this lead rule is model guidance, and a deterministic control of analyst-supplied leads is pending (issue #120). Mission working notes are never a channel for gaps. A refused or unavailable qualification retains no material, so it no longer requires an unperformed work explanation once a later successful qualification of the same capture in the same preparation is registered for that need; both requests remain accounted for in that need.

Discovery, acquisition, qualification submission and targeted checks run through the [shared scheduled-operation contract](#shared-execution-structure); saved-material consultation keeps its registered execution path, and no secondary task cache is maintained.

Handoff (`sources_prepared`, idle) is settlement, not dispatch, so system handoff omits the dispatch deadline and budget requirements. Per [ADR-027](../docs/decisions/027-settle-sources-at-limits-and-let-the-analyst-renew-the-window.md), when a continuation is available a Source preparation stop whose window has ended, including one that cut off an operation or a model call with an unknown outcome, is reclassified as `execution_time_limit`, suspends research at `sources_time_limit` and raises the `continue_sources_preparation` / `settle_sources_preparation` approval decision (active grants apply automatically; `Deny` is forbidden; public Resume refuses `sources_time_limit`). Renewal extends the preparation, harness and mission deadlines by the preparation window; settlement wakes the Source preparation handoff wait without consuming a running slot. `sourcesPreparationPhase` (`convex/domain/sources.ts`) is the single phase projection for the workspace and the Research partner.

## Workflow and Revision Contract

```text
Company confirmation → persistent framing dossier → proposed scope, questions & mandate
→ optional refinement → explicit Start research → Sources preparation
→ Investigation (common inquiry & inventory) → optional single Sources complement
→ Investigation re-examination & appraisals → grouped analyst review (versioned)
→ ≥1 retained appraisal → Synthesis (joint diagram & note, or non-establishment)
```

Start research atomically fixes framing, consumes 1 analysis, claims execution slot, and starts Source preparation. Initial discovery cannot spend Investigation's follow-up search round; Synthesis cannot reopen discovery. Grouped review binds decisions to immutable appraisal versions (zero retained stays at review). Completion validates artifacts, controls, and prerequisites per domain.

<a id="workbench-conversation-steering-and-instructions"></a>

### Research Partner Conversation, Steering and Instructions

The Research partner answers dossier questions by chaining authorized reads/searches without authoring controlled artifacts or claiming unperformed control. Queued messages wait outside active replies; `Steer` joins at the next invocation after in-flight calls settle. Forwarded requests persist original text, interpreted need, versions, and explicit treatment outcomes separately from transmission. The Research partner links an existing Source preparation need before checking capacity for a new request. The Source researcher owns admission and treatment, and the Research partner can inspect settled need outcomes. Analyst pause halts new research dispatch while allowing engaged work to settle and supporting read-only discussion/forwarded request queuing; Resume claims the slot and rechecks human prerequisites.

#### Public context during framing

Framing runs in the Pi Durable mission. Convex supplies the confirmed company, each active analyst message with its exact text and server-recorded date (retries and later consultations keep that date), the coverage preset, and the current program including analyst edits. Instructions and offered operations follow the current phase. At framing, distinguish analyst-supplied details from assumptions introduced in a query. After Start, the Research partner consults dossier material and routes unresolved checks under the [conversation contract](#research-partner-conversation-steering-and-instructions).

Public discovery and reading are separate. The Research partner inspects titles, publishers, URLs and available dates from [Exa search](../convex/integrations/exaSearchClient.ts), then reformulates or selects a publication to open. Selected non-SEC search results use [Exa Contents](../convex/integrations/exaContentsClient.ts); analyst-supplied public links in framing and Source preparation use pinned public retrieval first, with Exa Contents after a confirmed publisher refusal, an unsupported representation or a publisher timeout, and SEC links reuse the [SEC filing integration](../convex/integrations/secEvidence.ts), under [public URL intake](#public-url-intake-and-analytical-materialization). Material already authorized in the dossier is read through the shared passage tools, which preserve the captured version and its use restrictions. The framing grant and shared provider ledger govern external work: filing-index downloads and the filing read are admitted and settled independently ([SEC filing index](#sec-filing-index)), and an unknown dispatch confers no authority to repeat the call.

Direct publisher reads exclude listed items' JSON-LD and microdata publication dates and, when decoded HTML exceeds the [UTF-8 publication-tag byte limit](../convex/resourcePolicy.ts), preserve the text capture and record the skipped tag scan in the reading receipt.

Public search uses the same [documentary discovery authorization](../convex/domain/sources.ts) as the Source researcher: the dossier preset supplies the default focus, with an optional explicit focus. Query and orientation together must fit the documentary search length limit of the [resource policy](../convex/resourcePolicy.ts) before the company prefix; oversize input returns field guidance before provider I/O, without truncation. Provider receipts retain the actual oriented query.

An event choice identifies the chosen candidate by id and is idempotent by request key; URLs and instructions in its display label carry no analyst authority. It creates an analyst framing revision atomically against the displayed revision, recording the visitor, time, candidate, base revision and original alternatives revision, and queues or steers the analyst's clarification in the same step. Common questions and the chosen reading's questions survive; changing the choice appends a revision that restores the alternate questions from the saved alternatives. The fixed research brief identifies the selected event, and starting research with the choice open retains every reading.

At draft write, an analyst-identified event binds to exact causing-message text. For a public basis, each cited passage must resolve to an adopted reading for the active dossier, mission, message and instruction authority (including passages from separate reads), retaining the URL and exact excerpt, distinguishing publication date from reported event date and requiring dated support; discovery metadata alone cannot support the write. An initial write requires an explicit event basis, and an unresolved-event basis requires an `activityExcerpt` that occurs verbatim in both the active analyst request and the proposed scope, so a narrow proposal is never silently replaced by the company-level provisional program. Established programs keep legitimate inheritance, and the server never mutates question text with a condition prefix. Adopted searches and readings stay eligible for selection, continuation and new citations across provisional saves under unchanged authority; each new operation pins the current framing revision and rechecks authority before adoption, and analyst edits, steering, cancellation and stale execution keep their fences. Unavailable reads preserve prior valid readings and the analyst's explicit direction. Explicit Start fixes the program and its coverage preset for the Source researcher, which qualifies later documentary use under its own mandate. Provenance validity does not prove entailment: the [roadmap](../docs/ROADMAP.md#phase-6--framing-and-controlled-transition) keeps live economic judgment qualification separate, and the deterministic checks here do not establish that scope, questions, rationales or the published reply avoid assuming an unresolved event.

The Research partner records an ambiguous event as `unresolved_event`. Each candidate cites adopted public passages. Questions common to all interpretations omit `candidateIds`; a narrower question carries the distinct IDs of every candidate to which it applies. The write receipt returns the same basis, and the Source researcher receives the saved question memberships without inheriting the framing rationale. A focus refinement can retain the saved unresolved phrase; introducing or replacing it requires a verbatim quote from the active analyst message. Discovery results distinguish known publication dates from unknown ones. Before publication, an editable reply reviews competing documentary search results and readings admitted after its save, once per distinct evidence state; the save succeeds when the advisory exceeds available transaction or output capacity.

#### Shared documentary operations

The Research partner and the Source researcher use the [shared document reader](../convex/documentReading.ts) and [reading plan](../convex/domain/documentReadingPlan.ts) for single-document acquisition. Exa destinations are validated before receipt admission, and query-based `verify_public_context` reads its validated search results in one Contents batch under one reading grant and one receipt, with the same URL-matching rule as an individual read.

The Research partner and the Source researcher acquire a single observed publication through `acquire_document`. Source insertions respect the capacity of the Source preparation library from framing onward. The Source researcher can acquire a link issued by an adopted reading under its active preparation authority. Acquisition returns immutable capture metadata, a reading reference and the dates computed from the source row after appending the new observations. An issued refresh reference authorizes a distinct acquisition against an existing capture through the same grant and accounting; replaying a refresh reuses its result, and prior readings still resolve their original capture. A Source researcher reading that failed stays failed until research resumes; the system then asks for it again, once per resume, when an acquisition remains and the [attempt policy](#provider-boundaries) admits a call before the reading's deadline. A scheduled operation without model recovery does not hold its mission when its process dies: the worker's next check reports it unavailable, and the system asks once more for a Source researcher document without waiting for a resume. The repeated reading waits out its cooldown or the interrupted call, and the agent continues only once it has settled. A successful retry is reused afterwards. The shared `search_available_material` and `read_in_context` operations require issued references and return only the selected material, with context and page sizes set by the [resource policy](../convex/resourcePolicy.ts). Search coverage, page boundaries and representation completeness are distinct.

At the framing write boundary, the server resolves public citations and conditional-question support against adopted displayed passages. The administrator's revisioned policy (`framingCitationPolicy`) defaults to optional contextual reading; each new Research partner reply freezes the current setting, a stricter setting requires a displayed contextual reading, and older replies and existing associations retain their original authority. An explicit Start makes eligible cited and uncited captures available to the Source researcher without creating acquisition work, documentary qualification or retained membership. The Research partner can keep consulting authorized material under the fixed dossier during a research pause or settlement. Saved-material inspection reads only approved captures for its frozen corpus revision.

Previously adopted public readings remain replayable: the first authorized reuse of retained text imports it locally under one root and hash, and continuations read the retained text without reacquisition, distinguishing the displayed extent from acquisition completeness. Missing or incomplete text is reported for the affected document while other material remains available. Start admits eligible captures committed before launch even when the original retrieval time is unknown, and the Source researcher registers an imported capture through its own active preparation. The index owner publishes only a complete passage sequence, and readers can keep using a previously published index for the exact capture while a rebuild is incomplete. The reader and handoff can use retained quotations without another acquisition. Dossier purge revokes authority before the first deletion batch, and shared storage remains subject to reference checks.

## Semantic Controls and Analytical Outputs

Semantic controls run on qualification, inventory assertions/uses, appraisals, and synthesis; consultation, search, reading and handoff stay deterministic. Documentary examination keys findings by contribution, requires a non-supported finding to block every use, records exact need uses and targets restrictions at the affected scopes. The structured examiner reads the same immutable documentary distinctions as the Source researcher. An already-authorized retry of rejected documentary output receives actionable validation feedback and the retained, possibly truncated previous reply as untrusted data when the routed model window still leaves room for a reply as long as the refused one, otherwise the reason alone, otherwise no feedback; the diagnostic survives worker recovery, the examination identity and attempt count stay stable, and the journal retains each actual request. Transport failures and cut-off output receive no correction feedback. A missing explanation never drops an otherwise valid disposition, and explanation quality is evaluated against exact passages independently of deterministic disposition validation. Retention, need consultation and handoff use the same effective-use projection. Capture readings resolve only the active qualification for the selected preparation and capture. A historical examination is read as recorded evidence with an explicit absence of a current examination.

A structured preparation call reserves the model's full output envelope before dispatch and settles final cost from receipts. When a structured attempt returns, its terminal receipt, retained result and eligible billing request commit in one transaction, so a lost acknowledgement cannot leave billing scheduled without the known result. Billing grants neither adoption nor another model dispatch.

The protected Source researcher's reader may disclose the last materially different documentary decision beside the current note, but an earlier use counts as a comparison only when retained qualifications, receipts and journal order establish its effective state; otherwise it is labelled reported or unavailable. An absent check is never reported as an unexplained one.

Shared structured one-shot calls use native SDK streaming. Every structured-output call states its response schema, with field names and descriptions, in the system message through the shared response-contract middleware ([responseContract.ts](../convex/integrations/responseContract.ts)), because many providers use `response_format` only to constrain decoding and never show the schema to the model; `response_format` remains the enforcement mechanism, and `scripts/check-model-contracts.ts` refuses a structured-output entry point that does not import the middleware. The 128 KiB one-shot input allowance covers the prepared request and one schema copy, while model capacity is measured on the dispatched prompt and response format together. A run of consecutive JSON whitespace beyond the invocation's pinned limit (see [resource policy](../convex/resourcePolicy.ts)) aborts transport and retains the delivered fragment; capture failure preserves known usage. Visible output and structured results use text deltas only, and provider-supplied reasoning is retained separately for administrator inspection. Diagnostic prefixes from interrupted generations never become replay input, evidence or analyst output; only protected administrator/fixture readers can inspect them after worker loss.

| Boundary | Semantic responsibility |
| --- | --- |
| Documentary qualification/check | Passage fidelity, period, modality, attribution, restrictions, genuine comparability (`supported`, conflict, not established, unperformed). |
| Inventory contribution | Evidence/permitted use, `Fact`/`Inference`/`Hypothesis`/`Unknown`, scope, question-use rationale (admitted before appraisal). |
| Appraisal submission | Path from assertions/assumptions/mechanisms to economic impact; rivals, objections, decisive unknowns constrain result. |
| Synthesis submission | Transversal inferences, joint diagram-to-note fidelity, or reasoned non-establishment basis/limits. |

Reuse controls only on identical artifacts/evidences/rules/restrictions (no model equivalence adjudication). Unknown/missing outcomes never turn into admissibility.

### Analytical Control and Question Outcome Contracts

Unimplemented target per [ADR-026](../docs/decisions/026-use-typed-analytical-controls-and-materialized-question-outcomes.md): Appraisal and Synthesis submissions expose one artifact-family operation each (deterministic checks, closed model findings, then a deterministic `admissible`/`revision_required` initial disposition; a later `restricted` narrows affected uses and flags dependents). Investigation will maintain a materialized question-outcome projection separate from the Evidence Matrix `getSummary.questionCoverage` evidence-presence projection (`Unknown` evidence presence never constitutes an answer), gating grouped review and Synthesis.

## Context, Recovery and Resource Accounting

Keep evidence outside model windows: supply required context (scope, instructions, versions, open needs, awaited results), qualitative working memory (notes ≠ facts), and paginated retrievable history. Unrecoverable context overflow blocks explicitly.

Recoverable interruptions reuse confirmed work and replay an `unknown` outcome only where the shared [attempt policy](#provider-boundaries) allows it. When the analyst resumes or continues Source preparation under a new execution generation, a model call cut off by the window or the host limit is relinquished: it stays recorded, its reservation stays counted, it is never sent again, and the mission goes on with a new call. An operation still uncertain at the research deadline notifies the waiting owner immediately, including while documentary control remains in flight. Explicit continuation retires the expired unknown operation without replay or erasing its financial uncertainty; late replies cannot adopt results or change its disposition. If the Source researcher cannot resume while work remains, research pauses again; otherwise it hands over what it retained. A call lost to a disconnect inside the window still offers only the handover. An administrator can reopen a run that failed before ADR-027 settlement into the time-limit decision under a new execution generation, without resetting counters. Count all provider calls cumulatively per dossier from framing onward.

### Accepted Native Context and Compaction Design

The current Research partner keeps its operation admission outside model-rendered domain bytes, and its idle, unstarted framing projection stays minimal (research phase, status, generation, Start applicability, summary); generation and advisory review share that versioned projection and revision hash, and post-launch instructions appear only after Start. Current Convex state reaches the model through a native Pi prompt section; completed operations settle before rendering and the transcript frontiers are verified immediately before dispatch.

Controlled contribution statements, restrictions and inclusion status are projected uniformly across generation, consultation and review. Documentary metadata (`title`, `form`, explicit `filingDate` vs `publicationDate`) is supplied without inventing missing dates, and `limitReached` passage pagination stays distinct from discovery-allowance exhaustion. Context and compaction sizing derive from model capacity and Pi native sizing; oversized required context or an incomplete summary is refused rather than truncated, and large payloads are stored as immutable fragments within the conversation-log ceiling ([Locked resource limits](#locked-resource-limits)).

Under `known_final_v1`, reservations use full native capacity and pricing tiers and settle monotonically on confirmed provider costs, fencing unknown, conflicting and over-reservation outcomes. Ordinary verified unpinned OpenRouter native requests omit wire output caps when saved endpoint metadata supplies finite bounds, reserving that snapshot at policy price maxima. Provider enforcement of the stored maximum across later endpoint changes remains unverified; no lifetime output guarantee is claimed. Explicit compaction caps, pinned routes, historical unverified revisions and structured one-shots keep clamped output bounds, and automatic SDK context reductions add no wire cap to a verified unpinned native route. Reasoning-active calls omit temperature.

### Loop Prevention

Reuse confirmed results when versions match; count progress only on new material, changed contributions, resolved obligations, or first reads of distinct conversation fragments. Non-progress counts are diagnostic only: neither settled tools nor rejected completions stop automatically after a repetition count. Authorized correction can continue within existing cumulative capacity, deadlines and cancellation/generation fences; compaction or new IDs never reset budgets, and completion must still satisfy its domain contract. Preparation mismatch detection (`native_preparation_stalled`) is a separate guard.

### Traceability and Typed Outcomes

Correlate dossier, reply, mission, invocation, operation, and provider attempts. Provider-returned reasoning lives in a separate administrator-only invocation record; if its capture fails, log the invocation identifier and preserve the model outcome and its retry classification. Thinking blocks stay in internal Pi history and recovery snapshots for native tool-use replay only: observable replies are derived without them, raw invocation requests are excluded from every model-facing mission-history read, and analyst surfaces stay reasoning-free while authorized audit readers retain verbatim access. Journal serialized wire requests (excluding secrets) before dispatch and raw model replies plus provider receipts atomically before adoption. Late cancellation receipts settle cost without adopting output or advancing missions.

## Implementation Transition

Retired corpus-review code is not retained in the working tree: Git history preserves it verbatim, and only the minimal schema tables that Phase 5 still reads remain until Phase 8. Legacy corpus-review records keep their closed state sets and server-enforced approval boundaries so stored dossiers stay readable. New research enters through company confirmation and explicit Start, and workflow execution requires a Source preparation envelope or authorized reattachment to an existing Source preparation. Operators remove analyst research dossiers strictly via `dossierPurge.purgeResearchDossiers`, which stops running workflows, refunds the analysis, records an audit event, deletes children-first in bounded batches (including exclusively owned streaming diagnostics) and garbage-collects unreferenced captures while preserving shared immutable storage. Target analytical bindings (Investigation, Synthesis) remain unimplemented and off-limits.

## Domain and Persistence

The schema owns legacy record shapes. These invariants must hold: decisions (`SourceDecision`, `ClaimDecision`, `ClaimDimensionDecision`, `AssessmentDecision`) are append-only analyst records with heads maintained transactionally in derived `sourceReviewItems`; a `CorpusRevision`, `SourceCapture` bytes and `SourceSelectionProposal` snapshots are immutable, and a proposal creates no decision; `Company` identity is the canonical CIK and each admitted visitor holds one invitation slot; plan questions are immutable and coverage is derived; a `Claim` links evidence as `supporting`/`counter`/`context` and an `Unknown` binds to a question.

## Source Preparation and Selection

### Captures and qualification

Retain normalized content, resolved URL, timestamp, hash, and parser versions. Preparation uses all structured passages when they fit the one-shot input allowance, else scoped retrieval. Scoped `no_substantive_content` withholds conflicting contributions while preserving independent ones; targeted additions remain pending. Documentary control is the only structured preparation operation; the retired one-shot qualification and comparison operations are deleted.

### Scoped retrieval

New preparations snapshot their retrieval identity (`structured-v1` indexing, `stable-passages-v1` ordering) so ranking is reproducible. Retrieval is lexical or hybrid (Workers AI embeddings), and hybrid degrades explicitly to lexical on absent configuration or partial failure. Preparation, the shared agent and the Source researcher's reader scope each query to one capture over the dossier-wide derived index namespace; hit and index bounds are in [Locked resource limits](#locked-resource-limits); query bounds are owned by the [resource policy](../convex/resourcePolicy.ts). Indexing failure leaves direct capture reading available.

## Acquisition, Validation and Providers

### Public URL intake and analytical materialization

Canonicalize HTTPS URLs; block private/loopback/link-local/reserved/metadata IPs, credentials, non-standard ports, and fragments; validate DNS before connect and every redirect (pinning validated numeric IP with Host/SNI). Materialization checks SHA/offsets strictly; Unstructured PDF Pipeline Jobs and live analytical adapters remain unfinished. Showcase fixtures require exact normalized-input manifest matches.

### Typed analytical tasks and policy

Installed legacy tasks (source relevance, claim/contradiction/entailment/dimension/brief) stay behind versioned schemas and deterministic `pass`/`needs_review`/`blocked` policy gates; target missions do not inherit dimension-based review.

### Provider boundaries

OpenRouter (via AI SDK / Pi native) and experimental CLIProxyAPI Codex subscription access (pinned release/digest, private credentials, no API-key fallback) are the supported routing boundaries. SEC uses identifying direct HTTP under aggregate rate limits, and every SEC company-data, submissions and confirmed-filing request goes through the pinned SEC transport (`convex/integrations/pinnedSecRequest.ts`), which owns authority-before-DNS, validated-address connection, rate grant, redirect refusal and body bounds; the caller records the receipt. See [SEC retry admission](#sec-retry-admission). Exa discovery stays metadata-only. Buffered provider responses are bounded by named limits ([resource policy](../convex/resourcePolicy.ts)); native SSE deadlines derive from execution authority plus the settlement grace, not fixed guesses. An interrupted generation schedules one OpenRouter billing lookup with no redirects or automatic retries; an administrator can retry it after the lookup lease. For structured work, a recognized raw finish or exact generation-lookup cancellation establishes remote termination independently of cost. A fenced local worker and proven remote termination allow an eligible scheduled operation one successor under the same input, preparation and deadline.

| State | Allowed attempt policy |
| --- | --- |
| Never dispatched | Initial primary route plus 1 technical fallback. |
| Confirmed HTTP 408/429/500/502/503/504 or invalid output | 1 additional explicit recovery attempt on primary route (no fallback), bounded by remaining allowances. A Source preparation document read has at most 3 attempts per transport step. |
| Unknown outcome (timeout, disconnect, expired started receipt) | Zero additional attempts of the same call, except a Source preparation document read: once research resumes, or when its started receipt expires unanswered. A timed-out direct publisher read continues through Exa Contents. |
| Valid uncertainty, missing config, cancellation, disabled paid work, billing error | Zero fallback; terminal failure stays distinct. |

A persisted recovery cooldown separates attempts and honors a longer `Retry-After`.

#### SEC retry admission

A SEC retry requires a persisted response with HTTP 408, 429, 500, 502, 503 or 504. Attempt 2 may start at the later of 15 seconds after settlement and the recorded `Retry-After`. HTTP 403 is terminal, even when it represents throttling. A timeout, disconnect or expired started receipt leaves the dispatch outcome unknown and does not admit another attempt. A framing filing-index miss has a single attempt per file. Source preparation can admit a further attempt of a filing read within its recorded authority: once research resumes after a failed or unanswered read, or once an expired started receipt shows that its process died.

#### SEC filing index

A shared index keyed by CIK and accession (`convex/secFilingIndex.ts`) holds SEC filing rows. Only the `refresh_filing_index` operation downloads the issuer's recent submissions file for four causes: preflight for an active visitor with a matching two-way claimed invitation link, dossier creation from a preflight made before admission, research-start revalidation, and a framing or Source preparation read that misses the index. A read miss then downloads only the annexes covering the accession year or the following year, stopping at the first match. Preflight before admission downloads no filings. Every successful download is stored as a shared fetch record and every request retains a provider receipt. Initial discovery stores the filing date and primary document from revalidation's download on each SEC source, with the filing date linked to that fetch record. Filing retrieval uses a direct document URL or a stored primary document. An accession-root URL without a stored primary document fails before any SEC request. Rows without a primary document, and accessions listed with conflicting dates, are not indexed, so their filing dates stay unknown. Index downloads use none of the dossier's reading allowance and count as technical work in qualification, with no count cap and no reserved cost; a read miss still needs room for the reading that follows wherever a reading grant applies. New ordinary dossiers read confirmed SEC filings within the framing mission's time and SEC rate limits without using readings. A malformed filing list never blocks a confirmed company identity. Fetch records survive dossier purge without their provider-receipt link. The SEC integration (`secUserAgent` in `convex/integrations/sec.ts`) is the only owner of the client identity rule, and the pinned SEC transport is the only code that sends it: the transport adds `SEC_USER_AGENT` to every request, and without it refuses after the first authority check, so a stale execution still reports `stale_execution`, and before DNS or a rate-limit grant with the typed `sec_not_configured` outcome. The in-process company index cache serves nothing without it, so company search reaches the same refusal. Callers never handle the identity. Company search, preflight, revalidation, framing and Source preparation reads, index misses and evidence retrieval therefore send no SEC request without it, record one undispatched failed attempt and report `sec_not_configured`, which no caller retries; there is no built-in default identifier. A sec.gov page that is not a confirmed filing of the dossier company is read as an ordinary public page, outside this transport and without the identity.

## Access, Resources and Security

### Admission and execution authority

Five stable `Invitation` slots (1 admin, `analyst-1`..`analyst-3`, and local browser `analyst-4`, usable only on loopback with `E2E_FIXTURES_ENABLED=true`) use reusable 4-digit codes stored as salted HMAC-SHA-256 digests; an attempt is consumed atomically before the digest is checked. Each visitor receives 3 lifetime analyses and 1 active research slot; an analyst pause releases the slot and Resume reclaims it atomically under the run's execution generation. One kernel policy enforces visitor, workspace, dossier, role, phase and version for native and agent callers alike. `researchRuns.purpose` (`research`, `evaluation`, `browser_test`) isolates purposes, and `browserTestContext` gives Playwright finite-lived private contexts derived only from claimed invitations.

The [workspace admission owner](../convex/runWorkspace.ts) is the single identity-linked visitor lookup site, shared by admission checks, admission-state reporting and invitation claiming. The Biome rule is a literal-pattern speed bump with only that module exempted; the public admission contract test enforces the caller-access contract. Caller lookup and caller admission belong to that module; the pure [admission predicate](../convex/domain/visitorAdmission.ts) owns the definition and is imported directly: an active visitor linked to the invitation that is claimed by that same visitor. Admission-state reporting exposes this decision as `admitted` and withholds the workspace otherwise; the protected route, research start, workspace menu and SEC preflight consume it rather than visitor status. Caller access, administrative access, dossier execution, discovery and approved-corpus handoff fences, source preparation, previews, same-code reentry and local qualification/fixture ownership use the predicate. Same-code reentry refuses an inconsistent claim without repairing or reclaiming it. Every public Convex function refuses anonymous, non-admitted (including missing or mismatched invitation claims), revoked and foreign callers unless the [public admission contract test](../src/__tests__/convex/access/public-admission.test.ts) lists it as an exception with its reason, and invitation bootstrap runs only as an internal function.

### Qualification campaigns

`pnpm workbench:qualify` runs finite scenarios from an immutable, hash-bound mandate against frozen code and manifests; [campaign commands and manifests](../.agents/skills/workbench-evaluation/references/campaigns.md) own the operating procedure and [qualificationCampaignPolicy.ts](../convex/qualificationCampaignPolicy.ts) owns the manifest contract. The application enforces the following.

- A live grant requires an explicit campaign mandate. The `known_final_v1` accounting policy is canonicalized before the mandate hash, and the grant, protocol and protected relay route must agree. Inconsistent conflict accounting cannot authorize dispatch.
- Research duration for qualification-funded Source preparation work is anchored to Start and shortened only by the context expiry, never renewed implicitly. Scenario capacity is bounded by the [qualification mandate limits](#locked-resource-limits).
- Before a paid lot is admitted, the campaign checks the required startup model calls (a fresh Research partner start and the first native turn of a warm Source researcher correction) against the effective lot, grant and case ceilings.
- A confirmed non-dispatch releases its financial reservation while keeping the application attempt; an uncertain or conflicting charge keeps its reservation across replay, and an unknown dispatch is inconclusive.
- Transport faults require the live relay, and cleanup revokes contexts and flags and exports evidence regardless of failure.
- After a failed case, independent cases continue only with settled whole-lot accounting, no engaged effects, released workers and publication controls, and remaining authority. Unsafe stops leave later cases unrun, and continuation never changes the failed lot verdict.

Website enrichment is visual-only and accepts nonblank credential-free HTTPS URLs.

### Locked resource limits

`convex/resourcePolicy.ts` owns canonical defaults, clocks and unit derivations; `convex/resourceLimits.ts` derives the dossier search result limit from those constants, and `convex/deploymentSettingsEffective.ts` is the single reader of the three administrator-owned budgets (public context allowance, Source preparation envelope, preparation window) over the code defaults, and `convex/deploymentSettings.ts` owns their administrator writes. All limits run under `authority_native_v1` and the Convex Node action host lifetime of 10 minutes (a Convex platform limit, recorded in the [resource policy inventory](../docs/verification/2026-11-10-resource-policy-inventory.md)) plus a 10 s receipt grace; hitting it raises `node_action_deadline`, surfaced as `execution_interrupted`.

| Boundary | Accepted limit |
| --- | --- |
| Access attempts | 5 per anonymous identity and 25 deployment-wide per 15 minutes; the deployment-wide window applies only to non-loopback deployments, so local browser tests and qualifications are not throttled. |
| Ranked company search | 40 search results, locally paginated from 1 immutable result. |
| Website enrichment | 30-day cache; max 5 metadata results; 3 displayed + selected/session; 12/session & 25/deployment per 15m; 1 attempt, 5s timeout. |
| Visual preview | 1 h cache; 2 renders per visitor/run/source per 30 s. |
| Search result scope | 48 initial search results; 60 retained/frozen (prepared) or 48 (legacy). |
| Discovered recommendations | Legacy `ceil(initial / 2)` (24 at 48); prepared dossiers maximum 24; analyst refs excluded. |
| Acquisition & normalized | 16 MiB each (declared/decompressed); max 400 PDF pages and 5 redirects. |
| Analytical passages | 512 per source; quotations max 4,000 chars; fail explicitly on broken pins. |
| Source acquisition attempts | 2 initial (+1 explicit recovery for preparation); [SEC retry admission](#sec-retry-admission) and 10s abortable timeout; Exa Contents 120s timeout. |
| Documentary control | Routed model context window, checked with the transport's token estimate before dispatch (`context_capacity`); inputs and journaled requests above 512 KiB are retained as fragments; prepared capability native output; mission deadline + 10s grace. |
| Native replay storage | Commits above 512 KiB are fragmented; cumulative 32 MiB per conversation or mission; replay pages ≤256 commits / 2 MiB, checking cancellation and the 25s lease clock. |
| Preparation accounting | Constants `SOURCE_PREPARATION_WORK_LIMIT` (120 valid responses) + `SOURCE_PREPARATION_INCIDENT_LIMIT` (40 confirmed dispatched failures), both reserved pre-dispatch (ceiling = sum, 160) and frozen on each preparation at claim. |
| Preparation execution | Positive preparation window from the effective deployment settings (default 15 minutes), frozen as `deadlineAt` at claim and renewal; qualification runs keep `researchDurationMs`. |
| Preparation route ceiling | USD 0.15 / 1M input tokens and USD 0.60 / 1M output tokens. |
| Qualification mandate | Scenarios within 160 work units / 60 acquisitions; context expiry at most 2 h. |
| One-shot materialized output | 700 KiB. |
| Structured parsing & retrieval | 100,000 blocks & 20,000 searchable units/capture; 64 lexical hits/capture/tx (fused 64); vector top 256. |
| Embeddings & allowance | Max 32 inputs/request, 2 active attempts/dossier, 30s, 1 MiB, 833,333 submitted UTF-8 bytes/dossier (USD 0.01 @ USD 0.012/1M). |

### External I/O and transient preview

Authorize operations, leases and generations before DNS/HTTP; revalidate before persistence; treat external and model text as untrusted evidence. The visual preview calls a standalone Playwright `POST /render` that uses a fresh ephemeral context and returns a PNG only (no HTML, text or OCR). It is gated on an active owned run, a claimed invitation and a pending decision, cached per source and purged on decision. Chromium connects through an authenticated loopback CONNECT proxy that validates numeric public IPs across every redirect and blocks service workers, WebSockets, downloads and non-GET requests. Authentication precedes body processing.

### Frozen framing qualification observations

Frozen framing and Source preparation replay serve hash-pinned document bytes from the mandate only to a bound local browser-test context with fixture authority; they replace documentary I/O only, create no provider receipts or charges, never fall back to live retrieval, and leave model generation under campaign accounting. A genuine Start still fixes framing and creates the Source preparation mission.
