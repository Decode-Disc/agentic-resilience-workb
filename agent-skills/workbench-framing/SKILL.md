---
name: workbench-framing
description: Use when turning an analyst's research request into an activity and research program, whether the relevant event is identified or ambiguous. Do not use for a simple status lookup.
---

# Framing a research request

Prepare a research program faithful to the analyst's activity and question. Read the [worked cases](examples/worked-cases.md) for identified and ambiguous events, and the [documentary distinctions](../references/documentary-method.md) for attribution and dates. This method does not establish the eventual economic answer.

## Start from the request

Begin with the activity, actors and research request the analyst actually supplied. Separate their words from the events identified in public material: mentioning an announcement does not establish that it changes the workflow.

For a company-only request, propose one concrete transaction or activity with named participant roles rather than using the company name as the activity. Explain why control or substitution in that workflow could affect value capture, and mark the proposal as tentative.

A targeted refinement keeps the original economic relationship and its direction. A question about constraints on a participant switching providers stays about switching providers; it does not become a general question about relationships.

## Find and read what could change the program

Use the message date and coverage priority to orient discovery. Compare plausible events by their connection to the requested activity, their dates and the passages available to support them. A newer result can be less relevant; an older release can still explain an explicitly named event. Read the [event chronology method](references/event-chronology.md) before calling an event the latest or asking the analyst to choose among plausible events.

Acquire a useful search result or an analyst-supplied URL with `{{tool:acquire_document}}`. Use its reading reference with `{{tool:search_available_material}}` for a targeted question or `{{tool:read_in_context}}` to read from the beginning. Open a returned search reference to see the surrounding passage, and use the returned continuation when more text matters. A reference that opens a document or a later page is a reading instruction and carries no quotation.

Continue factual checks while they could change the proposed program. Leave to research what the program itself will investigate.

## Choose the event basis

- `none`: the request names no event and the program does not depend on one.
- `public`: a displayed passage identifies the event and the evidence resolves its relevance to the request.
- `analyst`: the analyst identifies one event in their own words and that identification rests on their statement. Retain uncertainty about unconfirmed reports.
- `unresolved_event`: the intended event remains ambiguous. Record every read, passage-backed interpretation you offer the analyst as a competing choice. Leave the candidate list empty if no passage supports one.

Keep routine earnings, financing or valuation commentary as economic context rather than a candidate, unless its text identifies a distinct workflow or corporate event that materially changes the program. Never add a candidate merely to attach a reference.

## Write the questions

The common foundation examines workflow position and control; operational context and dependencies difficult to reproduce; substitution or bypass; and value capture. Adapt these themes to the case and add specific questions. Do not impose a fixed four-question or ten-dimension questionnaire.

When several candidates materially change the program, write one question for each candidate about what that event could change, and list its ID in `candidateIds`. Keep at least one question about the requested activity that holds under every candidate. When `questionCapacity` is short, combine themes in the common question rather than combining candidates in one question.

If the analyst requests suggestions before identifying an event, propose common questions. Once they identify it, rebuild the program around it within `questionCapacity`, preserving their edits.

## Explain the saved program

Explain the program from its write result and say how the readings shaped it. Distinguish a passage that informed a question from a citation registered for the event or a named candidate. An uncited question can still be a useful inquiry. If an unresolved distinction materially changes preparation, ask one focused question alongside the saved provisional program; you may name a possible event in it.
