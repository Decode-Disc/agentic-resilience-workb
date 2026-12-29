import { preparationProgress } from "@/lib/presentation/source-preparation-progress";

type Snapshot = Parameters<typeof preparationProgress>[0];
type Work = NonNullable<Snapshot["sourcesWork"]>;
type Operation = Work["operations"][number];

/** Illustrative documents; none is collected or read. */
const documents: readonly [
    id: string,
    format: string,
    title: string,
    state: "found" | "captured",
][] = [
    ["press", "PRESS", "Repair networks and claims", "found"],
    ["8k-aug", "8-K", "Form 8-K · Aug 4, 2025", "found"],
    ["8k-may", "8-K", "Form 8-K · May 6, 2025", "found"],
    ["8k-feb", "8-K", "Form 8-K · Feb 25, 2025", "found"],
    ["proxy", "14A", "Proxy statement 2025", "found"],
    ["letter", "WEB", "Shareholder letter · 2025", "found"],
    [
        "guide",
        "PDF",
        "Claims platform integration guide for repair partners",
        "captured",
    ],
    ["10q1", "10-Q", "Form 10-Q · Q1 2025", "captured"],
    ["release", "PR", "Q2 2025 results release", "captured"],
    ["10k", "10-K", "Form 10-K · FY2025", "captured"],
    ["10q2", "10-Q", "Form 10-Q · Q2 2025", "captured"],
    ["deck", "DECK", "Investor day 2025 deck", "captured"],
];
const now = Date.now();

const source = ([id, format, title, state]: (typeof documents)[number]) =>
    ({
        id,
        format,
        title,
        state,
        url: "https://example.com/",
        unavailable: false,
        passagesAvailable: state === "captured",
    }) as Snapshot["sources"][number];
const check = (sourceId: string, startedAt: number) =>
    ({
        id: sourceId,
        title: "Check a documentary statement",
        status: "waiting",
        succeeded: false,
        summary: "",
        createdAt: startedAt,
        documentStep: { sourceId, step: "checking", startedAt },
    }) as Operation;

/** Three documents checked together, then the moment before the next step. */
export function preparationProgressExample(state: string, step: number) {
    const checking =
        state === "running" && step === 0 ? ["guide", "10q1", "release"] : [];
    return preparationProgress({
        sourcesPhase:
            state === "running"
                ? "collecting"
                : state === "paused"
                  ? "paused"
                  : "interrupted",
        preparation: null,
        sources: documents.map(source),
        sourcesWork: {
            missionId: "illustrative" as Work["missionId"],
            interruptionDetail: undefined,
            startedAt: now - 6_000,
            pausedMs: 0,
            operationsLimited: false,
            operations: checking.map((id, index) =>
                check(id, now - 43_000 + index * 4_000),
            ),
        },
    });
}
