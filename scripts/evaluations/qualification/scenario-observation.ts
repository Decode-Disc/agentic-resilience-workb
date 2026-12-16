import type { FunctionReturnType } from "convex/server";
import type { internal } from "../../../convex/_generated/api.js";
import type {
    ConfigurableCampaignManifest,
    QualificationScenario,
} from "../../../convex/qualificationCampaignPolicy.ts";
import {
    EXECUTION_WINDOW_MS,
    MAX_QUALIFICATION_CONTEXT_DURATION_MS,
    MODEL_SETTLEMENT_GRACE_MS,
    SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS,
    QUALIFICATION_TOOLING_POLICY as TOOLING_POLICY,
} from "../../../convex/resourcePolicy.ts";
import { QualificationFailure } from "./qualification.ts";

type Snapshot = FunctionReturnType<
    typeof internal.execution.fixtures.qualificationSnapshot
>;
export type WaitState = Extract<
    QualificationScenario["steps"][number],
    { action: "wait_for" }
>["state"];
export type ObservationDeadline = { step: string; at: number };

export function scenarioWaitDeadline(
    manifest: ConfigurableCampaignManifest,
    state: WaitState,
    startedAt: number,
    snapshot: Snapshot | undefined,
) {
    const run = snapshot?.run;
    const authority =
        state === "conversation_settled"
            ? (snapshot?.mission?.deadlineAt ?? startedAt + EXECUTION_WINDOW_MS)
            : (snapshot?.sourcesMission?.deadlineAt ??
              run?.executionHarnessDeadlineAt ??
              snapshot?.preparation?.deadlineAt ??
              (run?.researchStartedAt ?? startedAt) +
                  (manifest.researchDurationMs ??
                      SOURCES_QUALIFICATION_RESEARCH_WINDOW_MS));
    return Math.min(
        authority + MODEL_SETTLEMENT_GRACE_MS,
        manifest.expiresAt,
        snapshot?.contextExpiresAt ??
            startedAt + MAX_QUALIFICATION_CONTEXT_DURATION_MS,
        state === "paused"
            ? startedAt + TOOLING_POLICY.sourcePauseTimeoutMs
            : Infinity,
        manifest.mode === "deterministic"
            ? startedAt + TOOLING_POLICY.deterministicObservationTimeoutMs
            : Infinity,
    );
}

/** A request that never returns still releases the runner to perform cleanup. */
export async function beforeObservationDeadline<T>(
    deadline: ObservationDeadline,
    request: () => Promise<T>,
): Promise<T> {
    const exceeded = () =>
        new QualificationFailure(`step_deadline_exceeded:${deadline.step}`);
    const remaining = deadline.at - Date.now();
    if (remaining <= 0) throw exceeded();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const result = await Promise.race([
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(exceeded()), remaining);
            }),
            request(),
        ]);
        if (Date.now() >= deadline.at) throw exceeded();
        return result;
    } finally {
        clearTimeout(timer);
    }
}

export async function observeUntil(
    deadline: ObservationDeadline,
    interrupted: () => boolean,
    probe: () => Promise<boolean>,
) {
    const intervals = TOOLING_POLICY.observationIntervalsMs.values();
    let interval: number = TOOLING_POLICY.observationIntervalsMs[0];
    while (true) {
        if (interrupted()) throw new QualificationFailure("interrupted");
        if (await beforeObservationDeadline(deadline, probe)) return;
        interval = intervals.next().value ?? interval;
        const remaining = deadline.at - Date.now();
        if (remaining > 0)
            await new Promise((resolve) =>
                setTimeout(resolve, Math.min(interval, remaining)),
            );
    }
}
