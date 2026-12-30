import {
    conversationWorkDuration,
    useWorkClock,
} from "./conversation-work-duration";

/** Time since a recorded moment. It ticks on its own, so the work around it does not render every second. */
export function ElapsedTime({
    since,
    className,
}: {
    since: number;
    className?: string;
}) {
    const duration = conversationWorkDuration(
        new Date(since).toISOString(),
        useWorkClock(true),
    );
    // Read aloud, a figure changing every second would drown the step it belongs to.
    return (
        <span className={className} aria-hidden="true">
            {duration?.label}
        </span>
    );
}
