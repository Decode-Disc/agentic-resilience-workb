import type { Doc } from "@convex/_generated/dataModel";

type FramingRevisionBasis = NonNullable<Doc<"framingRevisions">["eventBasis"]>;

/**
 * Question conditions are stored per question. These helpers keep that stored
 * shape readable by downstream consumers without mutating question text.
 */

/** The structured condition recorded for one question. */
export function framingQuestionCondition(
    eventBasis: FramingRevisionBasis | null | undefined,
    questionId: string,
): { hypothesis: string } | undefined {
    if (eventBasis?.kind !== "open") return undefined;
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
