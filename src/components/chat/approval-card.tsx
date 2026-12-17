import {
    Alert02Icon,
    Cancel01Icon,
    CheckmarkCircle02Icon,
    Loading03Icon,
} from "@hugeicons/core-free-icons";
import { type JSX, useEffect, useId, useRef, useState } from "react";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { PlatformIcon } from "@/types/ui";
import styles from "./approval-card.module.css";

export type ApprovalCardState =
    | "request"
    | "running"
    | "done"
    | "denied"
    | "superseded";

export type ApprovalCardOption<V extends string = string> = {
    value: V;
    label: string;
    /** What choosing this outcome does, shown before it is chosen. */
    consequence: string;
    /** Offered as an unchecked opt-in once this outcome is chosen; confirming then reports `standing.value`. */
    standing?: { value: V; label: string };
    /** Shown and linked by aria-describedby; the outcome cannot be chosen while set. */
    disabledReason?: string;
};

const RECEIPT_ICONS: Record<
    Exclude<ApprovalCardState, "request">,
    { icon: PlatformIcon; spin?: boolean }
> = {
    running: { icon: Loading03Icon, spin: true },
    done: { icon: CheckmarkCircle02Icon },
    denied: { icon: Cancel01Icon },
    superseded: { icon: Cancel01Icon },
};

/**
 * Presents a pending decision as numbered outcomes the analyst chooses and then confirms, or the one-line
 * receipt of a decided request. It owns no persistence and does not decide whether an action is allowed.
 */
export function ApprovalCard<V extends string>({
    title,
    state,
    statusLabel,
    options,
    onChoose,
    receiptAction,
    className,
}: {
    title: string;
    state: ApprovalCardState;
    statusLabel?: string;
    options: readonly ApprovalCardOption<V>[];
    onChoose: (value: V) => void;
    /** Shown on a decided card, for example "Stop allowing". */
    receiptAction?: { label: string; onSelect: () => void };
    className?: string;
}): JSX.Element {
    const id = useId();
    const titleId = `${id}-title`;
    const optionsRef = useRef<HTMLDivElement>(null);
    const receiptRef = useRef<HTMLDivElement>(null);
    const prevStateRef = useRef<ApprovalCardState>(state);
    const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
    const [chosenIndex, setChosenIndex] = useState<number>();
    const [standing, setStanding] = useState(false);

    useEffect(() => {
        const previous = prevStateRef.current;
        prevStateRef.current = state;
        if (previous !== "request" || state === "request") return;
        const active = document.activeElement;
        if (
            active === document.body ||
            (active instanceof Node && optionsRef.current?.contains(active))
        )
            receiptRef.current?.focus();
    }, [state]);

    if (state !== "request") {
        const receipt = RECEIPT_ICONS[state];
        return (
            <div
                ref={receiptRef}
                tabIndex={-1}
                role="status"
                data-slot="approval-card"
                data-state={state}
                className={cn(styles.receipt, className)}>
                <Icon
                    iconNode={receipt.icon}
                    className={cn(
                        "size-4 shrink-0",
                        receipt.spin &&
                            "animate-spin motion-reduce:animate-none",
                    )}
                />
                {statusLabel && <span>{statusLabel}</span>}
                {state !== "running" && receiptAction && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={receiptAction.onSelect}>
                        {receiptAction.label}
                    </Button>
                )}
            </div>
        );
    }

    const chosen = chosenIndex === undefined ? undefined : options[chosenIndex];
    const standingChosen = Boolean(chosen?.standing && standing);
    const confirmValue = standingChosen
        ? chosen?.standing?.value
        : chosen?.value;
    const confirmLabel = standingChosen
        ? chosen?.standing?.label
        : chosen?.label;
    const confirm = () => {
        if (confirmValue !== undefined) onChoose(confirmValue);
    };
    const choose = (index: number) => {
        if (!options[index] || options[index].disabledReason) return;
        setChosenIndex(index);
        setStanding(false);
        optionRefs.current[index]?.focus();
    };
    const step = (from: number, direction: 1 | -1) => {
        for (let offset = 1; offset <= options.length; offset++) {
            const index =
                (from + direction * offset + options.length) % options.length;
            if (!options[index]?.disabledReason) return choose(index);
        }
    };

    return (
        <section
            aria-labelledby={titleId}
            data-slot="approval-card"
            data-state={state}
            className={cn(styles.card, className)}>
            <div className={styles.head}>
                <Icon iconNode={Alert02Icon} className="size-[15px] shrink-0" />
                <span id={titleId}>{title}</span>
                <span className={styles.flag}>Needs your decision</span>
            </div>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: number and arrow keys are shortcuts for the option buttons inside. */}
            <div
                ref={optionsRef}
                className={styles.options}
                onKeyDown={(event) => {
                    const index = Number(event.key) - 1;
                    const current = optionRefs.current.indexOf(
                        event.target as HTMLButtonElement,
                    );
                    if (event.key === "Enter" && current === chosenIndex) {
                        event.preventDefault();
                        confirm();
                    } else if (options[index]) {
                        event.preventDefault();
                        choose(index);
                    } else if (event.key === "ArrowDown") {
                        event.preventDefault();
                        step(current, 1);
                    } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        step(current, -1);
                    }
                }}>
                {options.map((option, index) => (
                    <button
                        key={option.value}
                        ref={(node) => {
                            optionRefs.current[index] = node;
                        }}
                        type="button"
                        className={styles.option}
                        aria-pressed={index === chosenIndex}
                        disabled={Boolean(option.disabledReason)}
                        aria-labelledby={`${id}-label-${index}`}
                        aria-describedby={cn(
                            `${id}-consequence-${index}`,
                            option.disabledReason && `${id}-reason-${index}`,
                        )}
                        onClick={() => choose(index)}>
                        <span aria-hidden="true" className={styles.key}>
                            {index + 1}
                        </span>
                        <span
                            id={`${id}-label-${index}`}
                            className={styles.label}>
                            {option.label}
                        </span>
                        <span
                            id={`${id}-consequence-${index}`}
                            className={styles.consequence}>
                            {option.consequence}
                        </span>
                        {option.disabledReason && (
                            <span
                                id={`${id}-reason-${index}`}
                                className={styles.reason}>
                                {option.disabledReason}
                            </span>
                        )}
                    </button>
                ))}
            </div>
            <div className={styles.foot}>
                {chosen?.standing ? (
                    <label
                        className={styles.standing}
                        htmlFor={`${id}-standing`}>
                        <Checkbox
                            id={`${id}-standing`}
                            checked={standing}
                            onCheckedChange={(checked) => setStanding(checked)}
                        />
                        Don’t ask again for this dossier
                    </label>
                ) : (
                    <span className={styles.hint}>
                        {chosen ? "Enter to confirm" : "Choose an option"}
                    </span>
                )}
                <Button
                    type="button"
                    size="sm"
                    disabled={!chosen}
                    onClick={confirm}>
                    {confirmLabel ? `Confirm: ${confirmLabel}` : "Confirm"}
                </Button>
            </div>
        </section>
    );
}
