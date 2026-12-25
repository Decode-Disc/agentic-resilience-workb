import type { SourcesPhase } from "@convex/domain/sources";

/** A Sources state's glyph: a live dot while working, otherwise a static mark. */
export type SourcesStateMark =
    | "live"
    | "clock"
    | "pause"
    | "warning"
    | "check"
    | "unperformed-check"
    | "unperformed"
    | "barred";
/** Follows the dossier status tones: accent while working, review when the analyst must look, success once fully handed off. */
export type SourcesStateTone =
    | "accent"
    | "review"
    | "ink"
    | "success"
    | "muted"
    | "destructive";

/**
 * The single owner of each Sources phase's label, tone and glyph. The stage panel
 * and the dossier badge both read it, so one phase never shows two meanings.
 */
export const sourcesPhaseState: Record<
    SourcesPhase,
    { label: string; mark: SourcesStateMark; tone: SourcesStateTone }
> = {
    collecting: { label: "Working", mark: "live", tone: "accent" },
    waiting: { label: "Waiting", mark: "clock", tone: "muted" },
    paused: { label: "Paused", mark: "pause", tone: "ink" },
    time_limit: { label: "Decision needed", mark: "warning", tone: "review" },
    completed: { label: "Prepared", mark: "check", tone: "success" },
    // Both ask for the analyst's look; only the first carried out its work.
    completed_with_gaps: {
        label: "Prepared with gaps",
        mark: "check",
        tone: "review",
    },
    partly_prepared: {
        label: "Partly prepared",
        mark: "unperformed-check",
        tone: "review",
    },
    ended_without_material: {
        label: "No material",
        mark: "barred",
        tone: "muted",
    },
    interrupted: { label: "Interrupted", mark: "unperformed", tone: "muted" },
    failed: { label: "Stopped", mark: "unperformed", tone: "destructive" },
    insufficient_evidence: {
        label: "Limited material",
        mark: "barred",
        tone: "muted",
    },
};
