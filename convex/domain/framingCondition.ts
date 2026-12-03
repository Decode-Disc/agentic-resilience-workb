import type { Doc } from "@convex/_generated/dataModel";

type FramingRevisionBasis = NonNullable<Doc<"framingRevisions">["eventBasis"]>;

export function isCandidateOpenEvent(
    basis: FramingRevisionBasis | null | undefined,
): basis is Extract<FramingRevisionBasis, { eventPhrase: string }> {
    return basis?.kind === "open" && "eventPhrase" in basis;
}

/**
 * Question conditions are stored per question. These helpers keep that stored
 * shape readable by downstream consumers without mutating question text.
 */

/** The structured condition recorded for one question. */
export function framingQuestionCondition(
    eventBasis: FramingRevisionBasis | null | undefined,
    questionId: string,
): { hypothesis: string } | undefined {
    if (eventBasis?.kind !== "open" || isCandidateOpenEvent(eventBasis))
        return undefined;
    const condition = (eventBasis.conditions ?? []).find(
        (item) => item.questionId === questionId,
    );
    return condition ? { hypothesis: condition.hypothesis } : undefined;
}

/** Renders a structured condition in prose; historical prefixed text stays unchanged. */
export function formatConditionalQuestion(
    text: string,
    hypothesis: string | undefined,
): string {
    if (!hypothesis?.trim()) return text;
    const prefix = `If ${hypothesis}, `;
    return text.startsWith(prefix) ? text : `${prefix}${text}`;
}

/**
 * The condition to disclose for a question. Historical v5-v13 revisions baked
 * `If <hypothesis>, ` into question.text, so their stored condition is not
 * disclosed a second time beside that already-conditional text.
 */
export function displayedQuestionCondition(
    eventBasis: FramingRevisionBasis | null | undefined,
    questionId: string,
    text: string,
): { hypothesis: string } | undefined {
    const condition = framingQuestionCondition(eventBasis, questionId);
    if (!condition) return undefined;
    if (text.startsWith(`If ${condition.hypothesis}, `)) return undefined;
    return { hypothesis: condition.hypothesis };
}

export function uncertaintySentence(
    basis: FramingRevisionBasis | null | undefined,
    audience: "analyst" | "agents",
) {
    if (!isCandidateOpenEvent(basis)) return undefined;
    const labels = basis.candidates.map((candidate) => candidate.label);
    const introduction = `${audience === "analyst" ? "Your request" : "The request"} mentions "${basis.eventPhrase}".`;
    if (!labels.length)
        return (
            introduction +
            " Workbench has not identified which event it refers to."
        );
    const list = new Intl.ListFormat("en", { type: "disjunction" }).format(
        labels,
    );
    const outcome =
        audience === "agents"
            ? "The analyst has not chosen."
            : labels.length === 1
              ? "Until you confirm, the program keeps the event open."
              : labels.length === 2
                ? "Until you choose, the program covers both."
                : "Until you choose, the program covers all of them.";
    return `${introduction} It could refer to ${list}. ${outcome}`;
}
