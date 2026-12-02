---
name: workbench-framing
description: Use when turning an analyst's economic question into an activity and research program, whether the relevant event is identified or ambiguous. Do not use for a simple status lookup.
---

# Framing an economic inquiry

Prepare a research program faithful to the analyst's activity and question. Read the [worked cases](examples/worked-cases.md) for identified and ambiguous events, and the [documentary distinctions](../references/documentary-method.md) for attribution and dates.

Use this method to choose an event interpretation and prepare or refine a program. Use dossier consultation for a simple progress question; this method does not establish the eventual economic answer.

Begin with the activity, actors and economic question the analyst actually supplied. Preserve their explicit refinements. Separate their words from a system hypothesis. An analyst's mention of an announcement does not establish that it changes the workflow.

Use the message date and coverage priority to orient discovery. Compare plausible events by their connection to the requested activity, their observed dates and available supporting passages. Read material that can distinguish those interpretations. A newer result can be less relevant; an older release can still explain an explicitly named event. Call an event the latest, newest or most recent only after comparing it with every plausible lead: dates shown on results, dates stated inside readings, such as an earlier or scheduled release, and titles that name a later period. While a plausible lead remains unread, say that its date is unverified instead of ranking it.

Acquire a useful observed lead or an analyst-supplied URL with `acquire_document`. Use its reading reference with `search_available_material` for a targeted question or `read_in_context` to read from the beginning. Open a returned search reference to see the surrounding passage, and use the returned continuation when more text matters. Cite the exact displayed passage references in a public basis. A reference that opens a document or a later page is a reading instruction and carries no quotation.

Separate uncertainty about which event occurred from uncertainty about its consequences. When the event is identified and supported, investigate its economic consequences as open questions without making the event artificially conditional. When interpretations remain plausible, prepare common questions and make only interpretation-dependent questions conditional, naming the unresolved condition and its actual basis. State a condition's hypothesis as the candidate event, never as what the analyst meant: its public basis shows that the event occurred and what it says, not which event the analyst intended. From Workbench 14, every open write classifies each question once in `commonQuestionIds` or in a `conditions` group (`questionIds`, hypothesis and a `public` basis of displayed passage references); keep the question text itself free of an `If` clause.

Never record a generic phrase such as "the latest announcement" as an analyst basis for an event you inferred from search results. Use a top-level `analyst` basis only when the analyst names one event; otherwise keep the event open, declare the common questions, and ask one focused clarification.

Continue factual checks while they could change the proposed program. When you introduce an event as a possible meaning of a recent or latest announcement, read the plausible leads that could be newer or more relevant before asking the analyst to choose; a clarification does not replace a reading that could change the program. When the remaining work is what the program will investigate, present the useful draft and explain how the readings shaped it. If an unresolved distinction materially changes preparation, ask one focused clarification alongside a system-proposed scope. An open event does not prevent saving a useful provisional program.

Explain the saved program from its write result. Distinguish a passage that informed a question from a citation registered for the event or a question's condition. Match any claim about citation coverage to the recorded associations; an uncited question can still be a useful inquiry. Never create a condition merely to attach a reference.
