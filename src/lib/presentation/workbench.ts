import type { api } from "@convex/_generated/api";
import { agentName } from "@convex/domain/agentIdentities";
import {
    SPENDING_LIMIT_REACHED,
    spendingLimitSentence,
} from "@convex/domain/spendingLimit";
import type { FunctionReturnType } from "convex/server";
import type { ConversationWorkItem } from "@/components/chat/conversation-activity";
import type {
    ConversationTurnEntry,
    ConversationTurnSnapshot,
} from "@/components/chat/conversation-turn";

type Work = NonNullable<
    FunctionReturnType<typeof api.workbench.snapshot>["activeWork"]
>;
type Operation = Work["operations"][number];

/** The same step on the same subject, whatever its outcome. */
const operationStep = (operation: Operation) =>
    `${operation.title}\n${operation.sourceId ?? operation.subject ?? ""}`;

/** One operation projection supplies both conversational turns and independent research missions. */
export function conversationOperations(
    operations: readonly Operation[],
    parentState: ConversationWorkItem["state"],
): ConversationWorkItem[] {
    return operations.map((operation, index) => ({
        id: operation.id,
        title: operation.title,
        state:
            operation.status === "completed"
                ? operation.succeeded
                    ? "completed"
                    : // The agent ran the step again: the first attempt is a detail, not a failure to act on.
                      operations
                            .slice(index + 1)
                            .some(
                                (later) =>
                                    operationStep(later) ===
                                    operationStep(operation),
                            )
                      ? "retried"
                      : "interrupted"
                : parentState === "interrupted" ||
                    parentState === "blocked" ||
                    parentState === "paused"
                  ? parentState
                  : operation.status === "waiting"
                    ? "waiting"
                    : "running",
        summary: [operation.subject, operation.summary]
            .filter(Boolean)
            .join(" · "),
    }));
}

function replacedReason(code: string) {
    if (code === "framing_program_required")
        return "The previous answer came before the research program was saved.";
    if (code === "response_contradiction")
        return "The previous answer did not match the current state of the dossier.";
    return "The previous answer could not be published as written.";
}

/** The acknowledgement, then replaced replies and steps in the order they happened. */
function workbenchTurnWork(
    work: Pick<Work, "operations" | "notes">,
    state: ConversationWorkItem["state"],
): ConversationTurnEntry[] {
    const operations = conversationOperations(work.operations, state);
    return [
        ...work.notes.map((note) => ({
            // Written beside the first steps, but it is what the analyst reads first.
            time: note.acknowledgement ? 0 : note.createdAt,
            entry: {
                kind: "note" as const,
                id: note.id,
                text: note.text,
                ...(note.replacedFor
                    ? { replacedReason: replacedReason(note.replacedFor) }
                    : {}),
                ...(note.acknowledgement ? { acknowledgement: true } : {}),
            },
        })),
        ...work.operations.flatMap(({ createdAt }, index) => {
            const operation = operations[index];
            return operation
                ? [
                      {
                          time: createdAt,
                          entry: { kind: "operation" as const, operation },
                      },
                  ]
                : [];
        }),
    ]
        .sort((a, b) => a.time - b.time)
        .map(({ entry }) => entry);
}

/** Translates persisted execution state into public work snapshots without exposing diagnostic keys. */
export function workbenchTurn(work: Work): ConversationTurnSnapshot {
    const state =
        work.turn.status === "published"
            ? "completed"
            : work.turn.status === "interrupted" ||
                work.turn.status === "cancelled"
              ? "interrupted"
              : work.missionStatus === "blocked"
                ? "blocked"
                : // Waiting for its own steps to return is still working on the reply.
                  "running";
    return {
        id: work.turn._id,
        agentId: "workbench",
        state,
        startedAt: new Date(work.turn.createdAt).toISOString(),
        finishedAt: work.turn.completedAt
            ? new Date(work.turn.completedAt).toISOString()
            : undefined,
        entries: [
            ...workbenchTurnWork(work, state),
            ...(work.turn.publishedMessageId || work.turn.preview
                ? [
                      {
                          kind: "message" as const,
                          id: `reply:${work.turn._id}`,
                          phase: "answer" as const,
                      },
                  ]
                : []),
        ],
    };
}
/** One line of the work shown where the research program will appear. */
export type ProgramStep = {
    id: string;
    label: string;
    state: ConversationWorkItem["state"];
    /** What was searched, or the page's title; shown beside the label. */
    subject?: string;
    url?: string;
};

const PREPARING_PROGRAM_COPY = "Working on the research program";

const PROGRAM_STEP_LABELS = {
    search: {
        running: "Searching the web",
        completed: "Searched the web",
        interrupted: "Could not search the web",
    },
    page: {
        running: "Reading",
        completed: "Read",
        interrupted: "Could not read",
    },
    program: {
        running: PREPARING_PROGRAM_COPY,
        completed: "Research program drafted",
    },
} as const;

/**
 * The recorded steps that build a research program, then what the reply is doing now. Between two steps nothing
 * records what is being written, so the last line only says what is known: the program is not saved yet, or it is.
 */
export function programSteps(
    operations: readonly Operation[],
    update: "preparing" | "ready",
): ProgramStep[] {
    const steps = operations.flatMap(
        ({ id, status, succeeded, framingStep: step }): ProgramStep[] => {
            if (!step) return [];
            const state =
                status !== "completed"
                    ? "running"
                    : succeeded
                      ? "completed"
                      : "interrupted";
            if (step.kind === "program")
                // A refused save is corrected and tried again; the work details keep the attempt.
                return state === "interrupted"
                    ? []
                    : [
                          {
                              id,
                              state,
                              label: PROGRAM_STEP_LABELS.program[state],
                          },
                      ];
            return [
                {
                    id,
                    state,
                    label: PROGRAM_STEP_LABELS[step.kind][state],
                    ...(step.kind === "search"
                        ? { subject: step.query }
                        : { subject: step.title, url: step.url }),
                },
            ];
        },
    );
    return steps.some(({ state }) => state === "running")
        ? steps
        : [
              ...steps,
              {
                  id: "current",
                  state: "running",
                  label:
                      update === "ready"
                          ? FINISHING_REPLY_COPY
                          : PREPARING_PROGRAM_COPY,
              },
          ];
}

/** The program is saved and nothing else is recorded as running: only the reply is left. */
export const FINISHING_REPLY_COPY = "Finishing the reply";
/** Why the program cannot be changed or started while a newer version waits for its reply. */
export const PROGRAM_UPDATE_HELD_COPY =
    "You can change the program once the reply appears.";

export function workbenchFailureCopy(code?: string, resumesAt?: number) {
    if (code === SPENDING_LIMIT_REACHED)
        return `${spendingLimitSentence(resumesAt)} Your messages and recorded work are saved; send your message again then.`;
    if (code === "public_context_allowance_unavailable")
        return "Public searches and readings are not available for this dossier, so this request cannot continue. Your dossier and messages are saved.";
    if (code === "definition_version_conflict")
        return "This conversation was started with an earlier version of the Workbench and cannot continue. Its messages remain readable. Start a new dossier to keep working with the Workbench.";
    if (code === "native_settlement_incomplete")
        return "This conversation requires recovery before another response can begin. Your messages and recorded work remain available. You can continue editing the research program directly.";
    if (code === "pi_storage_capacity" || code === "pi_commit_capacity")
        return "This conversation has reached its storage limit. Your messages and recorded work remain available in the dossier.";
    if (
        code === "missing_authorized_route" ||
        code === "configuration_unavailable" ||
        code === "paid_work_disabled"
    )
        return `The ${agentName("workbench")} cannot respond right now. Your dossier and messages are saved; send your message again later.`;
    if (
        code === "execution_deadline" ||
        code?.includes("budget") ||
        code === "context_capacity"
    )
        return "This response reached its preparation limit. Your program and recorded work remain available. Send a narrower request to continue.";
    return "This response could not finish. Your messages and recorded work remain available. Send another message to continue.";
}

const plural = (count: number, noun: string) =>
    `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Analyst capability key, exactly as the server analyst query returns it. */
export type AnalystCapability = FunctionReturnType<
    typeof api.deploymentReadiness.analyst
>[number]["capability"];

// Exhaustive over the server capability union: every key has analyst copy, so
// a blocked capability can never surface as a raw internal key.
const ANALYST_CAPABILITY_COPY: Record<AnalystCapability, string> = {
    workbench_agent: "the Research partner cannot respond",
    public_context_search: "public searches and readings are unavailable",
    sources_mission: "source preparation is unavailable",
    documentary_qualification: "documentary qualification is unavailable",
    source_previews: "document previews are unavailable",
};

/**
 * A calm analyst warning naming only the capabilities the current surface needs.
 * Returns undefined when every needed capability is ready; never exposes causes
 * or configuration details.
 */
export function analystReadinessWarning(
    readiness:
        | ReadonlyArray<{ capability: AnalystCapability; status: string }>
        | undefined,
    needed: ReadonlyArray<AnalystCapability>,
) {
    if (!readiness) return undefined;
    const blocked = needed
        .map((capability) =>
            readiness.find(
                (entry) =>
                    entry.capability === capability &&
                    entry.status === "blocked",
            ),
        )
        .filter((entry) => entry !== undefined)
        .map((entry) => ANALYST_CAPABILITY_COPY[entry.capability]);
    if (blocked.length === 0) return undefined;
    return {
        title: "Some capabilities are unavailable",
        description: `In this workspace right now, ${blocked.join("; ")}. Existing results stay readable, and your work is saved.`,
    };
}

/**
 * The research program's limits as the analyst reads them, from the server's Start admission. Start is offered
 * only when the server would accept it; each refusal names what the analyst can do next.
 */
export function researchProgramReadiness(
    researchStart: FunctionReturnType<
        typeof api.workbench.snapshot
    >["researchStart"],
    questionCount: number,
) {
    const capacity = researchStart.questionCapacity ?? undefined;
    return {
        questionLimit: capacity,
        addUnavailable:
            capacity !== undefined && questionCount >= capacity
                ? questionCapacityCopy(capacity)
                : undefined,
        startUnavailable: researchStartRefusalCopy(
            researchStart.block,
            capacity === undefined
                ? undefined
                : { capacity, excess: questionCount - capacity },
        ),
    };
}

/** Why a new question cannot be added; shared by the disabled control and a refused save. */
export function questionCapacityCopy(capacity: number) {
    return `This workspace can prepare documents for up to ${plural(capacity, "framed question")}. Edit a question to change focus.`;
}

/** Why a question cannot be added or suggested while another question's wording is open for editing. */
export const QUESTION_EDIT_OPEN_COPY =
    "Finish editing the current question first.";
/** Why a question cannot be added or suggested while the analyst's last program change is being saved. */
export const QUESTION_SAVE_PENDING_COPY = "Saving your change…";

/** Why Start cannot proceed, for the disabled control and for a refusal that raced it. Undefined when Start is available or no longer applies. */
export function researchStartRefusalCopy(
    code: string | null | undefined,
    capacity?: { capacity: number; excess: number },
) {
    if (
        !code ||
        code === "research_already_started" ||
        code === "framing_fixed"
    )
        return undefined;
    if (code === "framing_invalid")
        return "Add a research scope and at least one framed question to start.";
    if (code === "sources_need_capacity")
        return capacity && capacity.excess > 0
            ? `Remove ${plural(capacity.excess, "question")} to start. Source preparation can take on ${plural(capacity.capacity, "framed question")} in this workspace. Your research program is saved.`
            : "This program has more questions than source preparation can take on in this workspace. Remove a question to start. Your research program is saved.";
    if (code === "sources_configuration_unavailable")
        return "Source preparation is not available in this workspace yet, so research cannot start. Your research program is saved.";
    if (code === "analysis_limit_reached")
        return "Every analysis available to this workspace has been used, so research cannot start. Your research program is saved.";
    if (code === "execution_slot_unavailable")
        return "Another of your analyses is still running. Start this one when it finishes. Your research program is saved.";
    return "Research cannot start right now. Review the latest program, then try again. Your research program is saved.";
}

/** A consistency estimate is scoped to recorded facts; it never becomes a general truth score. */
export function responseCoherenceNotice(value: unknown) {
    if (!value || typeof value !== "object" || !("status" in value)) return;
    if (value.status !== "review_needed" && value.status !== "unavailable")
        return;
    const score =
        value.status === "review_needed" &&
        "support" in value &&
        typeof value.support === "number" &&
        Number.isFinite(value.support) &&
        value.support >= 0 &&
        value.support <= 1
            ? value.support
            : undefined;
    return {
        title:
            value.status === "unavailable"
                ? "Consistency check unavailable"
                : "Consistency with recorded actions: review needed",
        score:
            score === undefined
                ? undefined
                : `Estimated consistency: ${Math.round(score * 100)}%`,
        detail:
            value.status === "unavailable"
                ? "This explanation has not received a current consistency assessment."
                : score === undefined
                  ? "A limited status check flagged a possible inconsistency. The original explanation is retained."
                  : "This automated estimate concerns recorded actions and dossier state, not the factual accuracy of the whole explanation.",
    };
}
