# Start framing and source inspection

Design brief for the next Start card iteration, revised December 3, 2026. The [implementation outline and independent review record](06-structure-outline-framing-uncertainty.md#independent-review-corrections-december-2-2026) describe the delivered baseline. This revision replaces the status row, the per-question condition disclosure and the comparison sheet that were delivered on December 3 (see [Previous baseline](#previous-baseline-december-3-2026)). It follows D1a–D1c in [05](05-design-discussion-framing-uncertainty.md): one place carries the uncertainty, and each candidate's question names its event.

## Analyst task

An analyst reviewing a provisional program needs to see the economic questions immediately, understand why each matters, and launch research without first resolving anything. When a question depends on an ambiguous event in the request, they can see the readings, inspect their sources and pick the one they meant in one action. They can also start research with both readings kept.

## Design principle

Show the uncertainty only at the question that depends on it, and only as much as the analyst asks to see. Questions that hold under every reading come first and stand alone. Workbench never raises a status about the event above the program.

## What the analyst sees

| Situation | Start card and conversation |
| --- | --- |
| Reviewing the program | Lead with the full question text beside Q1, Q2, Q3 in program order. Each question can independently reveal its rationale and inline edit action, then collapse again. Keep the existing Start research action and composer within reach. Questions that do not depend on an open event appear first. |
| Event open, first view | Replace the event-dependent question with one collapsed row in its program position, for example “+1 question on “the latest announcement”, which can mean two events”. Quote the analyst's exact words (`eventPhrase`). The program count includes that row as a single question. The card shows no status row above the questions and no per-question condition disclosure. With several dependent questions, the row states their number and expands them grouped by candidate. With zero candidates, the row states that the event could not be identified and leaves the questions that do not depend on it unchanged. |
| Event choices open | Activating the row lays a sheet over the program card, rising from its lower edge below the dimmed program heading; the rest of the page is not dimmed. Ask “Which one did you mean by “{eventPhrase}”?” and state that both versions stay in the program until the analyst chooses. List the candidates as one single-choice group. Each candidate is one selectable row: a radio control, the event label, the source action on the same line, and below it the question that the candidate produces, which names its event. Below the group, “Something else? Tell Workbench” moves focus to the composer and keeps any draft. The sheet closes with its close button, Escape or a press outside it. |
| Analyst picks a candidate | One selection records the analyst decision and keeps only that candidate's questions in the program, without a model call. The kept question is marked as changed. Below it, “You chose {event label} · Change” replaces the group; **Change** reopens the group with the current choice selected. |
| Analyst describes another event | The reply goes through the conversation and the usual framing revision. When the workspace returns the saved analyst quote for an identification, show “You clarified” under the affected question, expandable to the exact excerpt. |
| Analyst adds a question | A new numbered row appears at the end of the list with the same inline editor as **Edit question** and icon-only cancel and confirm controls under the field. Enter adds and Escape cancels. The panel and the conversation composer keep their size and draft. |
| Analyst changes focus | Render the revised saved questions. “Focus on the insurer’s perspective” remains in the conversation. The event can remain open even when the analyst does not repeat its wording. |

## Recording the choice

Selecting a candidate is an analyst decision on the framing draft, not a conversational message. The choice is single: it identifies the one event the analyst meant. Keeping every reading is the default when nothing is selected, and narrowing a longer list without identifying the event remains a program edit through the existing question controls or the conversation. Persist it in Convex with the dossier, the framing revision it was made on, the chosen candidate id, the analyst and the time. Reject the selection when the revision has changed since the card was rendered, and show the current draft instead. Apply it deterministically from `candidates[].questionIds`: keep the chosen candidate's questions and remove the others from the draft. **Change** records a new decision that supersedes the earlier one and leaves it in the history. The decision remains inspectable in the dossier history and reaches the research brief as the analyst's identification of the event. Later framing revisions preserve it as an explicit analyst adjustment unless the analyst changes it. Starting research with the event still open keeps every candidate's questions, as today.

## Inspecting an announcement

Opening a source inspects evidence only. Selection happens through the row's radio control, never through the source action.

Offer **Source** when the saved citation resolves to the exact authorized document and passage. Open the existing reader at that passage with surrounding captured text and its capture-completeness label. Where only a verified publisher URL exists, use **Open original**. If a candidate has no available passage, show “No passage found” in place of the action and keep the candidate selectable. Preserve dossier and revision boundaries, including rejection of stale evidence after a question changes. Never substitute another document.

On a phone, give the reader its own reading surface. The readings sheet hides while the reader is open; returning restores it with the composer draft, scroll position and keyboard focus on the originating source action. Apply the same return behavior on desktop.

## Accessibility

Expose the candidates as a radio group labelled by the question “Which one did you mean…”. The source action is a separate focusable control outside the radio's label. Arrow keys move within the group without selecting; Space or Enter selects. After a selection, focus moves to the kept question. The collapsed row is a disclosure button with its expanded state announced.

## Previous baseline (December 3, 2026)

The delivered layout placed an “Announcement unresolved · N possible events” row above Q1, opened a comparison sheet grouped by candidate, kept a per-question “Condition” disclosure, and identified the event only through a typed reply. Its verification remains valid for the reader, source resolution and revision boundaries:

- In an authenticated local dossier with a controlled model, sending “Focus on the insurer’s perspective” changed Q1 from “Who controls claims routing?” to “Which routing decisions can the insurer override?” and left the announcement open. Sending “I meant the November service withdrawal” then produced a collapsed **You clarified** disclosure. Opening it displayed the saved excerpt “November service withdrawal”.
- A second authenticated dossier used a stored, multi-paragraph illustrative capture. The analyst opened the passage through its saved citation and returned to the originating citation. The reader displayed the capture’s completeness and adjacent text. These exercises checked the signed-in workflow and persistence with controlled inputs. Live model interpretation remains outside this verification.
- At 390 and 1280 pixels, the example allowed independent question expansion, keyboard entry and dismissal of the comparison and reader, and return to a partially written reply. Component and backend tests cover unavailable passages, original-only links and revision or dossier mismatches.

Validation passed for 138 tests across five suites, the application and Convex type checks, the production build, and the documentation and design checks. Local outcome receipt for revision `framing-start-source-reader-v16` (project `agentic-resilience-workbench`, sender `Codex`, event `implementation-verified`, key `framing-start-source-reader-v16`, message 1310) resides at `~/.local/state/agent-stack/notify/e90bd7a32e48fe4ba1b8f3c70769efa7d3fd63d47e093c98164b7d237f4a5570.json`.

## Verification for this revision

- Convex tests: a selection on the current revision keeps only the chosen candidate's questions and records the decision; a selection on a stale revision is rejected; **Change** supersedes without deleting history; a later framing revision preserves the choice; launch with the event open keeps every candidate's questions.
- Component tests: the radio group selects by keyboard and pointer, the source action does not select, “Tell Workbench” focuses the composer with the draft intact, and analyst-facing copy shows no internal field names.
- Browser: authenticated dossier at 390 and 1280 pixels, light and dark, covering first view, expansion, source and return, selection, **Change**, and launch with the event open.

The December 3 implementation passed 45 backend and 77 component tests, the application and Convex type checks, and the production build. A controlled response supplied candidate questions and a stored source for authenticated browser verification. Selection, source inspection and return, and changing the chosen event passed at 390 and 1280 pixels in both themes. A separate signed-in dossier started research with the event open. The final native radio controls were also exercised in the example at both widths and in both themes, and in a focused keyboard test. Live model interpretation was outside these checks.

Local outcome receipt for revision and key `framing-question-candidate-choice-v1` (project `agentic-resilience-workbench`, sender `Codex`, event `implementation-verified`, message 1311) resides at `~/.local/state/agent-stack/notify/81fafe5688eb18299bf21724d03c621412526f4388c78f9259d177ec27723c6c.json`.

Mobile scroll correction: at 390 × 667, expanding the candidate list previously placed its scrollable top at 95px behind a header ending at 204px. The question list now fits the space above the footer and composer. All seven mobile framing browser tests passed, including wheel scrolling and Chromium touch emulation. Local receipt for revision and key `framing-event-card-scroll-v2`, project `agentic-resilience-workbench`, sender `Codex`, event `implementation-verified`, message 1312: `~/.local/state/agent-stack/notify/d278f7dcab366ac0449318db9f795392518b11c21a12a341e5c575fe8f32953d.json`.
