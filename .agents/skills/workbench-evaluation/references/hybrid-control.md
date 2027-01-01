# Evaluating Hybrid Response Control

Read this reference when qualifying, tuning, or diagnosing hybrid response control (advisory controller, corrective reminders, and published reserve notices).

## Separate Each Control Stage

A controller can miss a contradiction, flag a correct explanation, or trigger an unhelpful correction. Locate the current contract in [context/TECH.md](../../../../context/TECH.md) and inspect the policy actually pinned to each turn (model identities, thresholds, and eligibility rules stay in their configuration owners).

- **Full stage trace:** Trace the initial draft, frozen authoritative facts, eligibility filter outcome, controller assessment, corrective reminder, revised draft, and published text with its separate reserve notice.
- **Independent quality judgment:** Judge initial and final answer quality independently of the controller using investigator-reviewed references to identify false alerts and missed contradictions. Never treat the controller's own score as an answer key or as a calibrated probability that the reply is true.
- **Containment vs success:** Distinguish an incorrect answer visibly contained under the publication contract from an unflagged false success claim. Neither is a semantic success, and valid advisory containment is not a mandatory execution failure.

## Controlled Comparison and Held-Out Validation

- **Hold inputs constant:** Compare eligible control-enabled and control-disabled cases using the same generator, inputs, and references. Include ambiguous-but-supported wording, genuine contradictions, unavailable checks, and exempt replies.
- **Separate accounting and eligibility:** Count generator, controller, and corrective calls separately (with latency, known charges, and unresolved reservations). Verify that ineligible replies trigger zero semantic-control calls and that correction never repeats business operations.
- **Held-out discipline:** Keep development examples distinct from held-out cases. Threshold tuning creates a new policy version requiring independent validation; preserve historical replacement cases as evidence for their original mechanism, and add current correction-and-reserve cases without rewriting their expected meaning.
