import type { api } from "@convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { readingLabels } from "@/components/workbench-ui/glyphs";
import {
    preparationDetail,
    sourcesPhasePresentation,
} from "@/lib/presentation/sources";

type Snapshot = FunctionReturnType<typeof api.workbench.snapshot>;
type Source = Snapshot["sources"][number];
type Operation = NonNullable<Snapshot["sourcesWork"]>["operations"][number];
type Step = NonNullable<Operation["documentStep"]>["step"];

export interface PreparationDocument extends Source {
    /** What the Source researcher is doing with it now, and since when; `waiting` when nothing runs until the step can continue. */
    step?: { label: string; since?: number; waiting?: boolean };
    note?: string;
}

/** What preparation is doing now. `since` is present only while something is under way. */
export interface PreparationActivity {
    working: boolean;
    text: string;
    since?: number;
}

/** The lanes in reading order, with what each says while it is empty. */
export const preparationLanes = [
    {
        id: "found",
        label: "Found",
        emptyMessage: "No document left to open.",
    },
    {
        id: "inProgress",
        label: "In progress",
        emptyMessage: "No document open right now.",
    },
    {
        id: "captured",
        label: "Captured",
        emptyMessage: "No document captured yet.",
    },
] as const;

/** What a requested stop is still finishing; the stage panel and the conversation say it alike. */
export const preparationSettlingCopy = {
    pausing: "Finishing the current step",
    handingOff: "Handing off what's prepared",
} as const;

const stepLabels: Record<Step, { now: string; waiting: string }> = {
    opening: { now: "Opening", waiting: "Waiting to open" },
    reading: { now: "Reading", waiting: "Waiting to read" },
    checking: { now: "Checking", waiting: "Waiting to check" },
};
/** The longest work is named first: a check outlasts the reads and openings beside it. */
const stepOrder: readonly Step[] = ["checking", "reading", "opening"];

const documentCount = (count: number) =>
    count > 1 ? `${count} documents` : "a document";

function stepText(step: Step, count: number) {
    const text = `${stepLabels[step].now} ${documentCount(count)}`;
    return step === "checking"
        ? `${text} against ${count > 1 ? "their" : "its"} text`
        : text;
}

interface EngagedStep {
    step: Step;
    /** Absent while the step is suspended. */
    since?: number;
}

/** Whether `a` says more than `b` about a document they both work on: work under way, then the longest, then the oldest. */
function outranks(a: EngagedStep, b: EngagedStep) {
    if ((a.since === undefined) !== (b.since === undefined))
        return a.since !== undefined;
    if (a.step !== b.step)
        return stepOrder.indexOf(a.step) < stepOrder.indexOf(b.step);
    return (a.since ?? 0) < (b.since ?? 0);
}

/** The one step to show for each document. */
function engagedSteps(work: Snapshot["sourcesWork"]) {
    const engaged = new Map<string, EngagedStep>();
    for (const { documentStep } of work?.operations ?? []) {
        if (!documentStep) continue;
        const { sourceId, step, startedAt } = documentStep;
        const entry = {
            step,
            since:
                startedAt === undefined
                    ? undefined
                    : sinceResume(work, startedAt),
        };
        const shown = engaged.get(sourceId);
        if (!shown || outranks(entry, shown)) engaged.set(sourceId, entry);
    }
    return engaged;
}

/** A running time never counts the pause it went through. */
function sinceResume(work: Snapshot["sourcesWork"], moment: number) {
    return Math.max(moment, work?.resumedAt ?? 0);
}

function currentActivity(
    snapshot: Pick<Snapshot, "preparation" | "sourcesWork">,
    engaged: ReadonlyMap<string, EngagedStep>,
): PreparationActivity {
    const steps = [...engaged.values()];
    for (const step of stepOrder) {
        const moments = steps.flatMap((entry) =>
            entry.step === step && entry.since !== undefined
                ? [entry.since]
                : [],
        );
        if (moments.length)
            return {
                working: true,
                text: stepText(step, moments.length),
                since: Math.min(...moments),
            };
    }
    const work = snapshot.sourcesWork;
    const operations = work?.operations ?? [];
    const search = operations.find(
        ({ needId, status }) =>
            needId !== undefined &&
            (status === "running" || status === "waiting"),
    );
    if (search) {
        const need = snapshot.preparation?.sourcesMission?.needs.find(
            ({ id }) => id === search.needId,
        );
        return {
            working: true,
            text: need
                ? `Searching for: ${need.information}`
                : "Searching for documents",
            since: sinceResume(work, search.createdAt),
        };
    }
    for (const step of stepOrder) {
        const count = steps.filter((entry) => entry.step === step).length;
        if (count)
            return {
                working: false,
                text: `${stepLabels[step].waiting} ${documentCount(count)}`,
            };
    }
    return {
        working: true,
        text: "Choosing the next step",
        ...(work && {
            since: sinceResume(
                work,
                Math.max(
                    work.startedAt,
                    ...operations.map(({ completedAt }) => completedAt ?? 0),
                ),
            ),
        }),
    };
}

/**
 * Where each document stands and what is under way, from recorded steps only.
 * A document has one place: a captured one returns to In progress while it is
 * read or checked. Nothing is in progress while preparation is not working, and
 * nothing moves while every engaged step is suspended.
 */
export function preparationProgress(
    snapshot: Pick<
        Snapshot,
        "sources" | "sourcesWork" | "sourcesPhase" | "preparation"
    >,
    { settling }: { settling?: keyof typeof preparationSettlingCopy } = {},
): {
    activity: PreparationActivity;
    lanes: Record<
        "found" | "inProgress" | "captured",
        readonly PreparationDocument[]
    >;
} {
    const phase = sourcesPhasePresentation(snapshot.sourcesPhase);
    const working = phase.workState === "running";
    const engaged = working
        ? engagedSteps(snapshot.sourcesWork)
        : new Map<string, EngagedStep>();
    const lanes = {
        found: [] as PreparationDocument[],
        inProgress: [] as PreparationDocument[],
        captured: [] as PreparationDocument[],
    };
    for (const source of snapshot.sources) {
        const engagedStep = engaged.get(source.id);
        if (engagedStep) {
            const { step, since } = engagedStep;
            lanes.inProgress.push({
                ...source,
                step:
                    since === undefined
                        ? { label: stepLabels[step].waiting, waiting: true }
                        : { label: stepLabels[step].now, since },
            });
        } else if (working && source.state === "capturing")
            lanes.inProgress.push({
                ...source,
                step: { label: stepLabels.opening.now },
            });
        else if (source.state === "captured") lanes.captured.push(source);
        else
            lanes.found.push({
                ...source,
                ...(source.unavailable && { note: readingLabels.unavailable }),
            });
    }
    const activity = working
        ? currentActivity(snapshot, engaged)
        : {
              working,
              text: preparationDetail(snapshot, { agentNamed: true }),
          };
    return {
        activity: {
            ...activity,
            ...(settling && { text: preparationSettlingCopy[settling] }),
        },
        lanes,
    };
}
