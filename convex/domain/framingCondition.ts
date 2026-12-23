import type { Doc } from "@convex/_generated/dataModel";

type FramingRevisionBasis = NonNullable<Doc<"framingRevisions">["eventBasis"]>;

export function isUnresolvedEvent(
    basis: FramingRevisionBasis | null | undefined,
): basis is Extract<FramingRevisionBasis, { kind: "unresolved_event" }> {
    return basis?.kind === "unresolved_event";
}

export function questionCandidateIds(
    basis: FramingRevisionBasis | null | undefined,
    question: { id: string; candidateIds?: string[] },
): string[] {
    return isUnresolvedEvent(basis) ? (question.candidateIds ?? []) : [];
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

/** Limits a question to its candidate events using their analyst-facing labels. */
export function candidateQuestionLabel(
    basis: FramingRevisionBasis | undefined,
    question: { id: string; candidateIds?: string[] },
) {
    if (!isUnresolvedEvent(basis)) return undefined;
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
    if (!isUnresolvedEvent(basis)) return undefined;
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
