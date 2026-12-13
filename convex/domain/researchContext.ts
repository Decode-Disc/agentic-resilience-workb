import type { Doc } from "@convex/_generated/dataModel";
import type { QueryCtx } from "@convex/_generated/server";
import { executionError } from "@convex/execution/errors";
import {
    candidateQuestionLabel,
    formatConditionalQuestion,
    framingQuestionCondition,
    uncertaintySentence,
} from "./framingCondition";

/** Resolves the committed documentary brief; the original request remains historical input. */
export async function readResearchContext(
    ctx: Pick<QueryCtx, "db">,
    run: Doc<"researchRuns">,
) {
    if (run.startMode !== "framed")
        return {
            framing: null,
            scope: run.researchAngle,
            researchAngle: run.researchAngle,
        };
    const framing = run.fixedFramingRevisionId
        ? await ctx.db.get(run.fixedFramingRevisionId)
        : null;
    if (!framing || framing.runId !== run._id)
        throw executionError("fixed_framing_unavailable");
    const scope = framing.content.scope;
    const questions = framing.content.questions.map((question) => {
        const basis = framing.eventBasis;
        const label =
            basis?.kind === "unresolved_event"
                ? candidateQuestionLabel(basis, question)
                : undefined;
        if (label) return `${label}: ${question.text}`;
        return formatConditionalQuestion(
            question.text,
            framingQuestionCondition(basis, question.id)?.hypothesis,
        );
    });
    const uncertainty = uncertaintySentence(framing.eventBasis, "agents");
    return {
        framing,
        scope,
        uncertainty,
        researchAngle: [
            scope,
            ...(framing.eventChoice
                ? [
                      `The analyst identified the event as ${framing.eventChoice.label}.`,
                  ]
                : []),
            ...(uncertainty ? [uncertainty] : []),
            ...(questions.length ? ["Research questions:", ...questions] : []),
        ].join("\n"),
    };
}
