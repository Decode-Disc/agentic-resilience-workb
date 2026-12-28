import { PI_LEASE_RENEW_INTERVAL_MS } from "@convex/resourcePolicy";
import { vi } from "vitest";

/** Lets fake time pass under a running worker, whose lease is renewed on the way as it is in production. */
export async function advanceRunningWorker(ms: number) {
    for (let left = ms; left > 0; left -= PI_LEASE_RENEW_INTERVAL_MS)
        await vi.advanceTimersByTimeAsync(
            Math.min(left, PI_LEASE_RENEW_INTERVAL_MS),
        );
}
