import { LinkSquare02Icon } from "@hugeicons/core-free-icons";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import Icon from "@/components/icon";
import { cn } from "@/lib/utils";
import { WorkbenchIcon } from "./glyphs";
import { listExitTransition, listTransition } from "./motion";
import styles from "./sourcing-lane.module.css";

/** Where a document opens: in the application, or at its original address in a new tab. */
export type SourcingDocumentTarget = { onOpen: () => void } | { href: string };

export interface SourcingDocument {
    id: string;
    format: string;
    title: string;
    target: SourcingDocumentTarget;
    /** What is being done with the document now; a `waiting` step shows no movement. */
    step?: { label: string; elapsed?: ReactNode; waiting?: boolean };
    note?: string;
}

export interface SourcingLaneProps {
    state: "found" | "inProgress" | "captured";
    label: string;
    documents: readonly SourcingDocument[];
    emptyMessage: string;
    /** Work is under way on these documents. */
    active?: boolean;
}

const laneIcons = {
    found: "search",
    inProgress: "clock",
    captured: "check",
} as const;

/** One stage of preparation. The lane scrolls, so every document stays reachable whatever their number. */
export function SourcingLane({
    state,
    label,
    documents,
    emptyMessage,
    active = false,
}: SourcingLaneProps) {
    return (
        <section
            aria-label={label}
            data-lane={state}
            className={cn(styles.lane, active && styles.running)}>
            <span className={cn(styles.header, active && styles.runningHeader)}>
                {active ? (
                    <span className={cn("wb-live", styles.liveDot)} />
                ) : (
                    <WorkbenchIcon
                        name={laneIcons[state]}
                        size={14}
                        strokeWidth={state === "captured" ? 2.2 : 1.8}
                    />
                )}
                <b>{label}</b>
                <span className="wb-meta">{documents.length}</span>
            </span>
            {documents.length === 0 && (
                <p className={cn("wb-meta", styles.metadata)}>{emptyMessage}</p>
            )}
            <motion.ul layoutScroll className={styles.documents}>
                {/* A document leaves one lane and arrives in another: gliding across would be cut at the edge of the scrolling lane. */}
                <AnimatePresence initial={false} mode="popLayout">
                    {documents.map((document) => (
                        <motion.li
                            key={document.id}
                            layout="position"
                            initial={{ opacity: 0, y: -6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{
                                opacity: 0,
                                transition: listExitTransition,
                            }}
                            transition={listTransition}>
                            <SourcingCard document={document} active={active} />
                        </motion.li>
                    ))}
                </AnimatePresence>
            </motion.ul>
        </section>
    );
}

function SourcingCard({
    document: { id, title, format, target, step, note },
    active,
}: {
    document: SourcingDocument;
    active: boolean;
}) {
    const external = "href" in target;
    const body = (
        <>
            <span className="wb-doc">{format}</span>
            <span className={styles.sourceText}>
                <b title={title}>{title}</b>
                {step ? (
                    <span className={styles.step} data-waiting={step.waiting}>
                        {step.label}
                        {step.elapsed}
                    </span>
                ) : (
                    note && <span className={styles.note}>{note}</span>
                )}
            </span>
            {external && (
                <>
                    <span className={styles.external}>
                        <Icon iconNode={LinkSquare02Icon} size={13} />
                    </span>
                    <span className="sr-only">(opens in a new tab)</span>
                </>
            )}
            {active && step && !step.waiting && (
                <span
                    className={cn("wb-sweep", styles.captureSweep)}
                    aria-hidden="true"
                />
            )}
        </>
    );
    return external ? (
        <a
            data-document={id}
            href={target.href}
            target="_blank"
            rel="noreferrer"
            className={styles.source}>
            {body}
        </a>
    ) : (
        <button
            type="button"
            data-document={id}
            className={styles.source}
            onClick={target.onOpen}>
            {body}
        </button>
    );
}
