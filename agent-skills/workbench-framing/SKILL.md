---
name: workbench-framing
description: Use when turning an analyst's research request into an activity and research program, whether the relevant event is identified or ambiguous. Do not use for a simple status lookup.
---

# Framing an economic inquiry

Prepare a research program faithful to the analyst's activity and question. Read the [worked cases](examples/worked-cases.md) for identified and ambiguous events, and the [documentary distinctions](../references/documentary-method.md) for attribution and dates.

Use this method to choose an event interpretation and prepare or refine a program. Use dossier consultation for a simple progress question; this method does not establish the eventual economic answer.

Begin with the activity, actors and research request the analyst actually supplied. Preserve their explicit refinements. Separate their words from the events identified in public material. An analyst's mention of an announcement does not establish that it changes the workflow.

Use the message date and coverage priority to orient discovery. Compare plausible events by their connection to the requested activity, their observed dates and available supporting passages. Read material that can distinguish those interpretations. A newer result can be less relevant; an older release can still explain an explicitly named event. Read the [event chronology method](references/event-chronology.md) before calling an event the latest or asking the analyst to choose among plausible events.

Acquire a useful observed search result or an analyst-supplied URL with `{{tool:acquire_document}}`. Use its reading reference with `{{tool:search_available_material}}` for a targeted question or `{{tool:read_in_context}}` to read from the beginning. Open a returned search reference to see the surrounding passage, and use the returned continuation when more text matters. Cite the exact displayed passage references in a public basis. A reference that opens a document or a later page is a reading instruction and carries no quotation.

Use a `public` basis when a displayed passage identifies the event and the evidence resolves its relevance to the request. Use an `analyst` basis when the analyst identifies one event in their own words and that identification rests on their statement. Retain uncertainty about unconfirmed reports. Keep routine earnings, financing, or valuation commentary as economic context rather than a candidate unless its text identifies a distinct workflow or corporate event that materially changes the program; never call an older candidate the newest or latest dated issuer announcement when a newer dated issuer release was observed, even if that release stays economic context.

Use `unresolved_event` when the intended event remains ambiguous. Keep `content.scope` neutral across the plausible readings rather than anchoring it to one candidate. Copy the analyst's event phrase verbatim without surrounding quotation marks. Give each plausible event a concrete label and displayed passage references, including every read, passage-backed interpretation you offer to the analyst as a competing choice. Leave the candidate list empty if no passage supports one. When multiple candidates materially change the program, include both common baseline question(s) about the requested activity (omitting `candidateIds`) and candidate-specific question(s) distinguishing those interpretations (listing the applicable candidate IDs in `candidateIds`), rather than making every question common or tying every question to one candidate. Omit `candidateIds` only on questions that apply unchanged under every candidate; whenever a question names a candidate event, product launch, ownership change, or candidate-specific mechanism, list the applicable candidate IDs in `candidateIds`. Phrase each question so contrary documentary findings remain possible rather than presupposing displacement, mitigation, or an unresolved outcome, and explain what each answer would distinguish economically. Ask for clarification when the alternatives materially change the program.

If the analyst requests suggestions before identifying an event, propose common questions. Once the analyst identifies the event, rebuild the program around it within `questionCapacity`, preserving analyst edits.

Continue factual checks while they could change the proposed program. When the remaining work is what the program will investigate, present the useful draft and explain how the readings shaped it. If an unresolved distinction materially changes preparation, ask one focused clarification alongside a system-proposed scope. An open event does not prevent saving a useful provisional program.

Explain the saved program from its write result. Distinguish a passage that informed a question from a citation registered for the event or a named candidate. Match any claim about citation coverage to the recorded associations; an uncited question can still be a useful inquiry. Never add a candidate merely to attach a reference.
