import { useEffect, useState } from "react";

/** The current time, refreshed every second while work is counted. */
export function useWorkClock(ticking: boolean) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (!ticking) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [ticking]);
    return now;
}

/** Computes working time once for live mission timers and retained response summaries, leaving out time spent stopped. Invalid or missing timestamps have no displayed duration. */
export function conversationWorkDuration(
    startedAt: string | undefined,
    endedAt: string | number | undefined,
    pausedMs = 0,
) {
    if (!startedAt || endedAt === undefined) return undefined;
    const start = Date.parse(startedAt);
    const end = typeof endedAt === "number" ? endedAt : Date.parse(endedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
    const seconds = Math.max(0, Math.round((end - start - pausedMs) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    const padded = (value: number) => String(value).padStart(2, "0");
    return {
        seconds,
        label: hours
            ? `${hours}h ${padded(minutes)}m ${padded(remainder)}s`
            : minutes
              ? `${minutes}m ${padded(remainder)}s`
              : `${seconds}s`,
    };
}
