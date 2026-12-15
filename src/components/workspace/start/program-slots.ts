import type { FramingUncertainty } from "./framing-citations";

/** One program position whose question depends on which event the analyst meant. */
export type EventSlot<Q> = {
    eventPhrase: string;
    versions: readonly { event: string; question: Q }[];
};

/**
 * The program as the analyst reads it. Questions that hold under every reading
 * stand alone; while an event stays open, the versions its candidates produce
 * share one position each, so every summary counts the same program.
 * Pass `openEvent` only while the event is unresolved.
 */
export function programSlots<Q extends { id: string }>(
    questions: readonly Q[],
    openEvent?: FramingUncertainty,
): { common: Q[]; slots: EventSlot<Q>[]; count: number } {
    const byId = new Map(questions.map((q) => [q.id, q]));
    const dependent = new Set(
        openEvent?.candidates.flatMap((c) => c.questions.map((q) => q.id)),
    );
    const common = questions.filter((q) => !dependent.has(q.id));
    const slots: {
        eventPhrase: string;
        versions: { event: string; question: Q }[];
    }[] = [];
    const occupied = new Map<string, number>();
    const candidates = openEvent?.candidates ?? [];
    for (const question of byId.values()) {
        const members = candidates.filter((c) =>
            c.questions.some((q) => q.id === question.id),
        );
        if (!members.length) continue;
        // Keep each branch in program order, including questions shared by several branches.
        const position = Math.max(
            ...members.map((c) => occupied.get(c.id) ?? 0),
        );
        for (const c of members) occupied.set(c.id, position + 1);
        if (!slots[position])
            slots[position] = {
                eventPhrase: openEvent?.eventPhrase ?? "",
                versions: [],
            };
        slots[position].versions.push({
            event: new Intl.ListFormat("en", { type: "disjunction" }).format(
                members.map((c) => c.label),
            ),
            question,
        });
    }
    return { common, slots, count: common.length + slots.length };
}

/**
 * One short label per program position; an open event's versions share theirs. A position holding one question
 * carries its id so a summary can open it; a position still awaiting the event's reading has no single question.
 */
export function programLabels<Q extends { id: string }>(
    questions: readonly Q[],
    openEvent: FramingUncertainty | undefined,
    label: (question: Q) => string,
): { id?: string; label: string }[] {
    const { common, slots } = programSlots(questions, openEvent);
    return [
        ...common.map((question) => ({
            id: question.id,
            label: label(question),
        })),
        ...slots.map((slot) => ({
            label: slot.versions
                .map(({ question }) => label(question))
                .join(" or "),
        })),
    ];
}
