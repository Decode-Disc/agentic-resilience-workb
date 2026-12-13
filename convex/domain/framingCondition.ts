import type { Doc } from "@convex/_generated/dataModel";

export const WORKBENCH_UNRESOLVED_EVENT_VERSION = 20;

export function supportsUnresolvedEventContract(version: number | undefined) {
    return (
        version !== undefined && version >= WORKBENCH_UNRESOLVED_EVENT_VERSION
    );
}

type FramingRevisionBasis = NonNullable<Doc<"framingRevisions">["eventBasis"]>;

export function isUnresolvedEvent(
    basis: FramingRevisionBasis | null | undefined,
): basis is Extract<
    FramingRevisionBasis,
    { kind: "open" | "unresolved_event" }
> {
    return basis?.kind === "open" || basis?.kind === "unresolved_event";
}

export function isCandidateOpenEvent(
    basis: FramingRevisionBasis | null | undefined,
): basis is Extract<FramingRevisionBasis, { eventPhrase: string }> {
    return isUnresolvedEvent(basis) && "eventPhrase" in basis;
}

export function questionCandidateIds(
    basis: FramingRevisionBasis | null | undefined,
    question: { id: string; candidateIds?: string[] },
): string[] {
    if (!isCandidateOpenEvent(basis)) return [];
    if (basis.kind === "unresolved_event") return question.candidateIds ?? [];
    return basis.candidates
        .filter((candidate) => candidate.questionIds.includes(question.id))
        .map((candidate) => candidate.id);
}

export function dropPredicateForChoice(
    basis: FramingRevisionBasis | undefined,
    candidateId: string,
) {
    return (question: { id: string; candidateIds?: string[] }) => {
        const ids = questionCandidateIds(basis, question);
        return ids.length > 0 && !ids.includes(candidateId);
    };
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

/** Limits a question to its candidate events using their analyst-facing labels. */
export function candidateQuestionLabel(
    basis: FramingRevisionBasis | undefined,
    question: { id: string; candidateIds?: string[] },
) {
    if (!isCandidateOpenEvent(basis)) return undefined;
    const ids = questionCandidateIds(basis, question);
    const labels = basis.candidates
        .filter((c) => ids.includes(c.id))
        .map((c) => c.label);
    return labels.length
        ? `Only for ${new Intl.ListFormat("en", { type: "disjunction" }).format(labels)}`
        : undefined;
}

export function uncertaintySentence(
    basis: Extract<FramingRevisionBasis, { eventPhrase: string }>,
    audience: "analyst" | "agents",
): string;
export function uncertaintySentence(
    basis: FramingRevisionBasis | null | undefined,
    audience: "analyst" | "agents",
): string | undefined;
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
