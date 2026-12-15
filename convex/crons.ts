import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
import { NATIVE_PROFILE_AUTO_REFRESH_INTERVAL_MINUTES } from "./resourcePolicy";

const crons = cronJobs();

/**
 * Backstop that picks up model catalogs left unprepared by a deploy changing the native profile
 * catalog. The internal action claims one catalog at a time and reuses the administrator refresh
 * path; the interval only bounds detection latency (see `convex/resourcePolicy.ts`).
 */
crons.interval(
    "refresh stale native input profiles",
    { minutes: NATIVE_PROFILE_AUTO_REFRESH_INTERVAL_MINUTES },
    internal.modelConfigurationActions.refreshStaleProfiles,
    {},
);

export default crons;
