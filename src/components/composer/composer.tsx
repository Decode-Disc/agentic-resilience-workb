import { animate, useReducedMotion } from "motion/react";
import {
    type ReactNode,
    type RefObject,
    useEffect,
    useRef,
    useState,
} from "react";
import "./composer.css";

/** Damped with no overshoot: the card follows the draft without bouncing while the analyst types. */
const DRAFT_HEIGHT_SPRING = {
    type: "spring",
    visualDuration: 0.28,
    bounce: 0,
} as const;
/** Long enough for the toolbar's delayed reveal to finish. */
const UNFOLD_REVEAL_MS = 320;

/**
 * Shared field surface and action separation; consumers retain input and submission ownership.
 * The card follows its content's height with a spring; reduced motion keeps the instant resize.
 * With `foldable`, the card rests as a single line until the analyst clicks or tabs into it and folds back once
 * attention leaves it; the consumer decides when folding is safe (an empty, idle draft).
 */
export function ComposerSurface({
    input,
    footer,
    context,
    foldable = false,
}: {
    input: ReactNode;
    footer: ReactNode;
    context?: ReactNode;
    foldable?: boolean;
}) {
    const surfaceRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const reduceMotion = useReducedMotion();
    const engaged = useComposerEngagement(surfaceRef);
    const folded = foldable && !engaged;
    const [revealing, setRevealing] = useState(false);
    const wasFolded = useRef(folded);

    useEffect(() => {
        if (wasFolded.current === folded) return;
        wasFolded.current = folded;
        if (folded) return;
        setRevealing(true);
        const timeout = window.setTimeout(
            () => setRevealing(false),
            UNFOLD_REVEAL_MS,
        );
        return () => window.clearTimeout(timeout);
    }, [folded]);

    useEffect(() => {
        const surface = surfaceRef.current;
        const content = contentRef.current;
        if (!surface || !content || reduceMotion) return;
        const frame = surface.offsetHeight - surface.clientHeight;
        let target = content.offsetHeight + frame;
        let running: ReturnType<typeof animate> | undefined;
        // The card keeps an explicit height that springs toward its content, so a change in the draft never resizes
        // the card (or the dock around it) inside this callback, and no frame shows the new height before the spring.
        surface.style.height = `${target}px`;
        const observer = new ResizeObserver(() => {
            const next = content.offsetHeight + frame;
            if (next === target) return;
            const from = surface.offsetHeight;
            target = next;
            running?.stop();
            surface.toggleAttribute("data-growing", next > from);
            running = animate(
                surface,
                { height: [from, next] },
                {
                    ...DRAFT_HEIGHT_SPRING,
                    onComplete: () => {
                        surface.removeAttribute("data-growing");
                        running = undefined;
                    },
                },
            );
        });
        observer.observe(content);
        return () => {
            observer.disconnect();
            running?.stop();
            surface.style.height = "";
            surface.removeAttribute("data-growing");
        };
    }, [reduceMotion]);

    return (
        <div
            ref={surfaceRef}
            data-slot="composer-surface"
            data-folded={folded ? true : undefined}
            data-revealing={revealing ? true : undefined}>
            <div ref={contentRef} className="composer-content">
                {context && <div className="composer-context">{context}</div>}
                <div className="composer-field">{input}</div>
                {footer}
            </div>
        </div>
    );
}

/**
 * True while the analyst works in the composer: from a press or focus inside it until one lands elsewhere.
 * A menu opened from the composer keeps it engaged, since its popup renders outside the card.
 * A press settles engagement only once its click has been delivered: folding or unfolding moves the field and the
 * dock around it, and the click would otherwise land on whatever now sits under the pointer.
 */
function useComposerEngagement(surfaceRef: RefObject<HTMLDivElement | null>) {
    const [engaged, setEngaged] = useState(false);
    useEffect(() => {
        const surface = surfaceRef.current;
        if (!surface) return;
        setEngaged(surface.contains(document.activeElement));
        let pressing = false;
        // A choice in a list the composer opened (a slash command) returns focus to the field, so it keeps it open.
        const settle = (event: Event) => {
            if (
                (event.target instanceof Node &&
                    surface.contains(event.target)) ||
                surface.contains(document.activeElement)
            )
                setEngaged(true);
            else if (!surface.querySelector("[data-popup-open]"))
                setEngaged(false);
        };
        const onPointerDown = () => {
            pressing = true;
        };
        const onFocusIn = (event: Event) => {
            if (!pressing) settle(event);
        };
        const onClick = (event: Event) => {
            pressing = false;
            settle(event);
        };
        const onPointerCancel = () => {
            pressing = false;
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("focusin", onFocusIn);
        document.addEventListener("click", onClick);
        document.addEventListener("pointercancel", onPointerCancel);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("focusin", onFocusIn);
            document.removeEventListener("click", onClick);
            document.removeEventListener("pointercancel", onPointerCancel);
        };
    }, [surfaceRef]);
    return engaged;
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
