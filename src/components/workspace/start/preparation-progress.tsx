import type { Id } from "@convex/_generated/dataModel";
import { AnimatePresence, motion } from "motion/react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { AgentIdentity } from "@/components/chat/agent-identity";
import { SOURCES_AGENT } from "@/components/chat/conversation-agent";
import { ElapsedTime } from "@/components/chat/elapsed-time";
import {
    listExitTransition,
    listTransition,
} from "@/components/workbench-ui/motion";
import { SourcingLane } from "@/components/workbench-ui/sourcing-lane";
import {
    type PreparationActivity,
    type PreparationDocument,
    preparationLanes,
    type preparationProgress,
} from "@/lib/presentation/source-preparation-progress";
import { cn } from "@/lib/utils";
import { documentTarget } from "./dossier-documents";
import styles from "./preparation-progress.module.css";

/** What the Source researcher is doing now. It moves only while a recorded step or its next choice is under way. */
export function PreparationActivityBar({
    activity: { working, text, since },
}: {
    activity: PreparationActivity;
}) {
    return (
        <div className={styles.activity} data-working={working}>
            <AgentIdentity agent={SOURCES_AGENT} className="font-medium" />
            <div role="status" className={styles.text}>
                <AnimatePresence initial={false} mode="wait">
                    <motion.p
                        key={text}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{
                            opacity: 1,
                            y: 0,
                            transition: listTransition,
                        }}
                        exit={{
                            opacity: 0,
                            y: -4,
                            transition: listExitTransition,
                        }}>
                        {text}
                    </motion.p>
                </AnimatePresence>
            </div>
            {since !== undefined && (
                <ElapsedTime since={since} className={styles.elapsed} />
            )}
            {working && (
                <span
                    className={cn("wb-sweep", styles.sweep)}
                    aria-hidden="true"
                />
            )}
        </div>
    );
}

/** Whether the stylesheet stacks the lanes in the room they have; it alone owns that width. */
function useStackedLanes(lanes: RefObject<HTMLDivElement | null>) {
    const [stacked, setStacked] = useState(false);
    useLayoutEffect(() => {
        const element = lanes.current;
        if (!element) return;
        const measure = () => {
            const columns = getComputedStyle(element).gridTemplateColumns;
            setStacked(columns !== "" && !columns.includes(" "));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [lanes]);
    return stacked;
}

/** Keyboard focus on a document follows it into its new lane, where a new card replaces the one that leaves. */
function useFocusFollowsDocument(
    lanes: RefObject<HTMLDivElement | null>,
    documents: ReturnType<typeof preparationProgress>["lanes"],
) {
    useLayoutEffect(() => {
        const focused = document.activeElement;
        if (
            !(focused instanceof HTMLElement) ||
            !lanes.current?.contains(focused)
        )
            return;
        const id = focused.dataset.document;
        const lane = preparationLanes.find((candidate) =>
            documents[candidate.id].some((entry) => entry.id === id),
        );
        const place = lanes.current.querySelector(`[data-lane="${lane?.id}"]`);
        if (!id || !place || place.contains(focused)) return;
        for (const card of place.querySelectorAll<HTMLElement>(
            "[data-document]",
        ))
            if (card.dataset.document === id) card.focus();
    }, [lanes, documents]);
}

/** Every document of the preparation, each in the one lane its recorded state gives it. */
export function PreparationLanes({
    documents,
    openDocument,
}: {
    documents: ReturnType<typeof preparationProgress>["lanes"];
    /** Opens a document in the Documents reader. */
    openDocument: (sourceId: Id<"sources">) => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const stacked = useStackedLanes(ref);
    useFocusFollowsDocument(ref, documents);
    const card = (document: PreparationDocument) => ({
        id: document.id,
        title: document.title,
        format: document.format,
        target: documentTarget(document, openDocument),
        note: document.note,
        step: document.step && {
            label: document.step.label,
            waiting: document.step.waiting,
            elapsed: document.step.since !== undefined && (
                <ElapsedTime since={document.step.since} />
            ),
        },
    });
    // Stacked, the work under way comes first, for the keyboard as for the eye.
    const order = stacked
        ? [...preparationLanes].sort(
              (a, b) =>
                  Number(b.id === "inProgress") - Number(a.id === "inProgress"),
          )
        : preparationLanes;
    return (
        <div ref={ref} className={styles.lanes}>
            {order.map(({ id, label, emptyMessage }) => (
                <SourcingLane
                    key={id}
                    state={id}
                    label={label}
                    active={documents[id].some(
                        ({ step }) => step && !step.waiting,
                    )}
                    documents={documents[id].map(card)}
                    emptyMessage={emptyMessage}
                />
            ))}
        </div>
    );
}
