import { isResumableResearchPause } from "@convex/domain/transitions";
import { PauseIcon, PlayIcon } from "@hugeicons/core-free-icons";
import Icon from "@/components/icon";
import { Button } from "@/components/ui/button";

type ResearchControl = "pause" | "keep" | "resume";

/** The one control research accepts now, shared by the stage panel and the conversation. */
export function availableResearchControl(snapshot: {
    run: Parameters<typeof isResumableResearchPause>[0] & {
        researchPauseRequested?: boolean;
    };
    researchControlAvailable: boolean;
    researchResumeAvailable: boolean;
    sourcesPhase: string;
}): ResearchControl | null {
    const { run } = snapshot;
    if (!snapshot.researchControlAvailable) return null;
    if (run.researchPauseRequested) return "keep";
    // The time-limit decision is only made on its approval card; a generic Resume would renew the window unasked.
    if (snapshot.sourcesPhase === "time_limit") return null;
    if (isResumableResearchPause(run))
        return snapshot.researchResumeAvailable ? "resume" : null;
    return run.executionStatus === "running" ? "pause" : null;
}

const labels: Record<ResearchControl, string> = {
    pause: "Pause research",
    keep: "Keep researching",
    resume: "Resume research",
};

/** Pauses, resumes or withdraws a requested pause. `agentName` gives the short form used on that agent's own row. */
export function ResearchControlButton({
    control,
    agentName,
    onPause,
    onResume,
}: {
    control: ResearchControl;
    agentName?: string;
    onPause: () => void;
    onResume: () => void;
}) {
    const short = control === "pause" ? "Pause" : "Resume";
    return (
        <Button
            variant={control === "resume" && !agentName ? "default" : "outline"}
            size={agentName ? "xs" : undefined}
            aria-label={
                agentName
                    ? control === "keep"
                        ? `${labels.keep}: ${agentName}`
                        : `${short} ${agentName}`
                    : undefined
            }
            onClick={control === "pause" ? onPause : onResume}>
            <Icon
                iconNode={control === "pause" ? PauseIcon : PlayIcon}
                size={agentName ? 13 : 15}
            />
            {agentName && control !== "keep" ? short : labels[control]}
        </Button>
    );
}
