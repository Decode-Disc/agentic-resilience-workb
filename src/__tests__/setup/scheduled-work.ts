import { run as runWorker } from "@convex/execution/piWorker";
import { vi } from "vitest";
import type { SettingsWriter } from "@/__tests__/setup/firecrawl";
import { registeredHandler } from "@/__tests__/setup/process-death";

/** Freezes time and the mission's worker, so a test drives the scheduled reading itself. */
export function freezeScheduledWork() {
    vi.useFakeTimers({
        toFake: [
            "Date",
            "setTimeout",
            "clearTimeout",
            "setInterval",
            "clearInterval",
        ],
    });
    vi.stubEnv("EXA_API_KEY", "fixture-only");
    vi.spyOn(registeredHandler(runWorker), "_handler").mockResolvedValue(null);
}

/** Lets time pass under fake timers and the scheduler run everything that becomes due. */
export async function elapse(t: SettingsWriter, delay: number) {
    await vi.advanceTimersByTimeAsync(delay);
    for (;;) {
        await t.finishInProgressScheduledFunctions();
        const due = await t.run(({ db }) =>
            db.system
                .query("_scheduled_functions")
                .filter((q) =>
                    q.and(
                        q.eq(q.field("state.kind"), "pending"),
                        // Scheduled times carry a rounding below one millisecond.
                        q.lt(q.field("scheduledTime"), Date.now() + 1),
                    ),
                )
                .first(),
        );
        if (!due) return;
        await vi.advanceTimersToNextTimerAsync();
    }
}
