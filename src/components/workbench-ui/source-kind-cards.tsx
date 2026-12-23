import { useId, useState } from "react";
import { WorkbenchIcon } from "@/components/workbench-ui/glyphs";
import { cn } from "@/lib/utils";
import styles from "./source-kind-cards.module.css";

/** Whether one kind of source was consulted enough: what was found, what was retained, what was left. */
export interface SourceKindSummary {
    id: string;
    label: string;
    found: number;
    retained: number;
    /** Contributions of the retained documents. */
    contributions: number;
    /** Nothing was retained and no decision is awaited; the card marks it. */
    noneRetained?: boolean;
    /** Found documents that are not retained, in the consumer's wording; absent when there are none. */
    left?: string;
}

/** One card per kind of source, for information only. Phones fold the cards behind one line. */
export function SourceKindCards({
    kinds,
}: {
    kinds: readonly SourceKindSummary[];
}) {
    const [open, setOpen] = useState(false);
    const cardsId = useId();
    const total = (count: "found" | "retained") =>
        kinds.reduce((sum, kind) => sum + kind[count], 0);
    return (
        <div>
            <button
                type="button"
                className={styles.toggle}
                aria-expanded={open}
                aria-controls={cardsId}
                onClick={() => setOpen(!open)}>
                <span>Sources consulted</span>
                <span className={styles.quiet}>
                    {total("retained")} of {total("found")} retained
                </span>
                <WorkbenchIcon name="chevron" size={14} />
            </button>
            <ul
                id={cardsId}
                className={styles.cards}
                data-open={open || undefined}
                aria-label="Documents by kind of source">
                {kinds.map((kind) => (
                    <li key={kind.id} className={cn("wb-glass", styles.card)}>
                        <span className={styles.head}>
                            <span className={styles.label}>{kind.label}</span>
                            <span>{kind.found} found</span>
                        </span>
                        {kind.found > 0 && (
                            <>
                                <span className={styles.retained}>
                                    <b data-none={kind.noneRetained}>
                                        {kind.retained}
                                    </b>
                                    <span>retained</span>
                                    {kind.retained > 0 && (
                                        <span className={styles.quiet}>
                                            · {kind.contributions}{" "}
                                            {kind.contributions === 1
                                                ? "contribution"
                                                : "contributions"}
                                        </span>
                                    )}
                                </span>
                                <span className={styles.quiet}>
                                    {kind.left ?? "All retained"}
                                </span>
                            </>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}
