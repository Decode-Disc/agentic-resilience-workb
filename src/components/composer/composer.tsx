import { animate, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef } from "react";
import "./composer.css";

/** Damped with no overshoot: the card follows the draft without bouncing while the analyst types. */
const DRAFT_HEIGHT_SPRING = {
    type: "spring",
    visualDuration: 0.28,
    bounce: 0,
} as const;

/**
 * Shared field surface and action separation; consumers retain input and submission ownership.
 * The field follows its draft's height with a spring; reduced motion keeps the instant resize.
 */
export function ComposerSurface({
    input,
    footer,
    context,
}: {
    input: ReactNode;
    footer: ReactNode;
    context?: ReactNode;
}) {
    const fieldRef = useRef<HTMLDivElement>(null);
    const draftRef = useRef<HTMLDivElement>(null);
    const reduceMotion = useReducedMotion();

    useEffect(() => {
        const field = fieldRef.current;
        const draft = draftRef.current;
        if (!field || !draft || reduceMotion) return;
        let settled = draft.offsetHeight;
        let running: ReturnType<typeof animate> | undefined;
        // Runs after layout and before paint, so the field starts from its previous height without a visible jump.
        const observer = new ResizeObserver(() => {
            const next = draft.offsetHeight;
            if (next === settled) return;
            const from = running ? field.offsetHeight : settled;
            settled = next;
            running?.stop();
            // Motion applies its first keyframe on the next frame; pinning the start now keeps this paint at `from`.
            field.style.height = `${from}px`;
            field.toggleAttribute("data-growing", next > from);
            running = animate(
                field,
                { height: [from, next] },
                {
                    ...DRAFT_HEIGHT_SPRING,
                    onComplete: () => {
                        field.style.height = "";
                        field.removeAttribute("data-growing");
                        running = undefined;
                    },
                },
            );
        });
        observer.observe(draft);
        return () => {
            observer.disconnect();
            running?.stop();
            field.style.height = "";
            field.removeAttribute("data-growing");
        };
    }, [reduceMotion]);

    return (
        <div data-slot="composer-surface">
            {context && <div className="composer-context">{context}</div>}
            <div ref={fieldRef} className="composer-field">
                <div ref={draftRef}>{input}</div>
            </div>
            {footer}
        </div>
    );
}

/** Keeps context, shared tools and the primary action aligned across both composer consumers. */
export function ComposerToolbar({
    tools,
    action,
    context,
}: {
    tools?: ReactNode;
    action: ReactNode;
    context?: ReactNode;
}) {
    return (
        <div data-slot="composer-toolbar">
            {context && (
                <div className="composer-toolbar-context">{context}</div>
            )}
            <div className="composer-tools">{tools}</div>
            <div className="composer-submit">{action}</div>
        </div>
    );
}
