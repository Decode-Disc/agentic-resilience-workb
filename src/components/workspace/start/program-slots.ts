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
    const depth = Math.max(
        0,
        ...(openEvent?.candidates.map((c) => c.questions.length) ?? []),
    );
    const slots = Array.from({ length: depth }, (_, index) => ({
        eventPhrase: openEvent?.eventPhrase ?? "",
        versions:
            openEvent?.candidates.flatMap((c) => {
                const id = c.questions[index]?.id;
                const question = id ? byId.get(id) : undefined;
                return question ? [{ event: c.label, question }] : [];
            }) ?? [],
    })).filter((slot) => slot.versions.length > 0);
    return { common, slots, count: common.length + slots.length };
}

/** One short label per program position; an open event's versions share theirs. */
export function programLabels<Q extends { id: string }>(
    questions: readonly Q[],
    openEvent: FramingUncertainty | undefined,
    label: (question: Q) => string,
): string[] {
    const { common, slots } = programSlots(questions, openEvent);
    return [
        ...common.map(label),
        ...slots.map((slot) =>
            slot.versions.map(({ question }) => label(question)).join(" or "),
        ),
    ];
}
