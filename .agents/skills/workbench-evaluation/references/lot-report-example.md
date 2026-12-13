# Lot Report Example

This illustrative report shows the expected shape of a user-facing lot closeout. The company, event and figures are placeholders, not a recorded case. Reply in the user's language and replace every placeholder with verified evidence from the lot.

## Example

The live lot finished and the campaign is closed. The verdict is still `failed` (8 of 11 checks pass), but the agent's behavior improved materially. I read every model response to verify each failure.

**What improved**

- The agent read both plausible events before framing, an older product launch and a recent ownership change. Its stated reason: "I'll read that newer candidate before framing, so I can tell the two interpretations apart."
- The saved program is usable: common questions, one conditional question per interpretation, the event left open and one focused clarification.
- The check that previously failed now passes, and the review cites the product passage that settles it.

**Each failure, verified**

1. *Material defect.* The reply invites the analyst to start research although the dispatched state said Start was unavailable. Likely cause: an unconditional method sentence about launchable programs, followed over the current state. This is presumed, not confirmed, because the model gave no reason on that call. Correction: make the method sentence depend on current Start availability.
2. *Legitimate but minor.* The agent called one event "the more recent" without opening two later leads. The product asks for checks that could change the program, but these leads were unlikely to. No correction proposed.
3. *Stricter than the product.* The review failed questions about switching constraints and bypass costs as presupposing their answer, but they match the product's common foundation. No instruction change; correct the check or reviewer guidance instead.

**Cost and state:** model calls and reported cost, review calls, temporary access removed, campaign closed, with links to the review report and raw model responses.

Should I correct the method sentence in point 1? Points 2 and 3 do not justify another correction.

## Why It Works

- Progress comes first, so a failed verdict does not hide what the correction achieved.
- Claims about model behavior quote the model's own response, and causes are labeled confirmed or presumed.
- Each review finding is classified, including where the review is stricter than the product.
- Only the material defect receives a correction; minor points are closed explicitly to avoid another tuning loop.
- It ends with one decision the user can answer in a word.
