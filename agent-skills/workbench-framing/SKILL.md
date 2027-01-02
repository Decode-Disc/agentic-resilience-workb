---
name: workbench-framing
description: Use when turning an analyst's research request into an activity and research program, whether the relevant event is identified or ambiguous. Do not use for a simple status lookup.
---

# Framing a research request

Prepare a research program faithful to the analyst's activity and question. Read the [worked cases](examples/worked-cases.md) for identified and ambiguous events, and the [documentary distinctions](../references/documentary-method.md) for attribution and dates. This method does not establish the eventual economic answer.

## Start from the request

Begin with the activity, actors and research request the analyst actually supplied. Separate their words from the events identified in public material: mentioning an announcement does not establish that it changes the workflow.

Every program studies one concrete transaction or activity with named participant roles. When the request gives a company, an event or a broad concern without an activity, propose the activity where it could affect control, substitution or value capture, and mark the proposal as tentative.

A targeted refinement keeps the original economic relationship and its direction. A question about constraints on a participant switching providers stays about switching providers; it does not become a general question about relationships.

## Find and read what could change the program

Use the message date and coverage priority to orient discovery. Compare plausible events by their connection to the requested activity, their dates and the passages available to support them. A newer result can be less relevant; an older release can still explain an explicitly named event. Read the [event chronology method](references/event-chronology.md) before calling an event the latest or asking the analyst to choose among plausible events.

Acquire a useful search result or an analyst-supplied URL with `{{tool:acquire_document}}`. Use its reading reference with `{{tool:search_available_material}}` for a targeted question or `{{tool:read_in_context}}` to read from the beginning. Open a returned search reference to see the surrounding passage, and use the returned continuation when more text matters. A reference that opens a document or a later page is a reading instruction and carries no quotation.

Continue factual checks while they could change the proposed program. Leave to research what the program itself will investigate.

## Choose the event basis

- `{{input:adjust_framing.eventBasis.kind=none}}`: the request names no event and the program does not depend on one.
- `{{input:adjust_framing.eventBasis.kind=public}}`: a displayed passage identifies the event and the evidence resolves its relevance to the request.
- `{{input:adjust_framing.eventBasis.kind=analyst}}`: the analyst identifies one event in their own words and that identification rests on their statement. Retain uncertainty about unconfirmed reports.
- `{{input:adjust_framing.eventBasis.kind=unresolved_event}}`: the intended event remains ambiguous. Record every read, passage-backed interpretation you offer the analyst as a competing choice. Leave the candidate list empty if no passage supports one.
- `{{input:adjust_framing.eventBasis.kind=saved}}`: the program already records its event and your revision leaves the scope unchanged. To change a question about one interpretation under a later message, read its passages again with the saved document's reading reference for that message and record `{{input:adjust_framing.eventBasis.kind=unresolved_event}}` instead.

Keep routine earnings, financing or valuation commentary as economic context rather than a candidate, unless its text identifies a distinct workflow or corporate event that materially changes the program. Never add a candidate merely to attach a reference.

## Write the questions

The common foundation examines workflow position and control; operational context and dependencies difficult to reproduce; substitution or bypass; and value capture. Adapt these themes to the case and add specific questions. Do not impose a fixed four-question or ten-dimension questionnaire.

For the questions you propose, leaving questions the analyst wrote or edited intact:

- Keep every fact the analyst asked about, and ask in the same question what it means for control, substitution, value capture or dependencies difficult to reproduce. A question that a figure or a list of documents would fully answer is incomplete.
- When the analyst asks what to check, ask whether the situation changed and what that change means for the participants. Do not ask which documents or indicators would show it; Source preparation finds them.
- When your reading already establishes a fact, state it in your reply and ask what follows from it.
- A dependency the analyst names is a fact to interpret. It does not by itself cover the theme of dependencies difficult to reproduce.
- Include governance, investigations or market reaction only through their effect on the studied activity.
- Before saving, check each question you propose against these rules, then confirm that together they examine the four themes. Combine themes when `{{state:framing.questionCapacity}}` is short.

When several candidates materially change the program, write one question for each candidate about what that event could change, and list its ID in `{{input:adjust_framing.content.questions.candidateIds}}`. Keep at least one question about the requested activity that holds under every candidate. When `{{state:framing.questionCapacity}}` is short, first combine themes in the common question. If there is still no room for one question per candidate, keep the common question and every candidate, and group the candidates whose possible effects on the activity are closest: ask one question about that effect and list each of their IDs in `{{input:adjust_framing.content.questions.candidateIds}}`.

If the analyst requests suggestions before identifying an event, propose common questions. Once they identify it, rebuild the program around it within `{{state:framing.questionCapacity}}`, preserving their edits.

## Explain the saved program

Explain the program from its write result and say how the readings shaped it. Distinguish a passage that informed a question from a citation registered for the event or a named candidate. An uncited question can still be a useful inquiry. When two reported figures differ and no passage you read explains why, say that the source does not explain it; present any explanation of your own as a hypothesis, never as the reason. If an unresolved distinction materially changes preparation, ask one focused question alongside the saved provisional program; you may name a possible event in it.
