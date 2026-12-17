import { agentName } from "@convex/domain/agentIdentities";
import {
    approvalActionCopy,
    approvalOutcomeText,
} from "@convex/domain/approvalCopy";
import type {
    ApprovalChoice,
    ApprovalRequestView,
} from "@convex/execution/approvalContracts";
import type {
    ApprovalCardOption,
    ApprovalCardState,
} from "@/components/chat/approval-card";

export const APPROVAL_STALE_COPY =
    "This was already decided. Showing the current state.";

const sourcesAgent = `The ${agentName("sources")}`;

const BLOCK_COPY: Record<string, string> = {
    execution_slot_unavailable:
        "Another of your analyses is running. Continue when it finishes, or use what's prepared now.",
    paid_work_disabled:
        "New research work is temporarily unavailable. You can use what's prepared now.",
    sources_settlement_requested: `You chose to use what's prepared. ${sourcesAgent} is handing off its material.`,
    sources_configuration_unavailable:
        "The research configuration for this step is unavailable. Review your current dossier before trying again.",
    sources_capacity_exhausted:
        "The documentary preparation capacity for this dossier has been reached.",
    sources_time_limit_decision:
        "A preparation decision is required before research can continue.",
    human_prerequisite_required:
        "This dossier is waiting for a decision before it can continue.",
    action_not_applicable:
        "This action does not apply to the dossier's current state.",
    research_control_not_supported:
        "This research step cannot be controlled from this request.",
    stale_execution:
        "This dossier has moved ahead since this request was created.",
    not_authorized: "You cannot apply this decision on the current dossier.",
    approval_choice_unavailable:
        "That choice is not available for this request.",
    approval_already_decided: APPROVAL_STALE_COPY,
};

/** Translates internal availability and refusal codes into analyst-readable copy. */
export function approvalBlockCopy(code: string): string {
    return (
        BLOCK_COPY[code] ??
        "This action cannot be applied right now. Review the current dossier before trying again."
    );
}

/** Explains a failed decision using the same availability copy as the approval card. */
export function approvalDecisionFeedback(code: string | null): string {
    if (
        code === "approval_already_decided" ||
        code === "stale_execution" ||
        code === "human_prerequisite_required"
    )
        return APPROVAL_STALE_COPY;
    return code
        ? approvalBlockCopy(code)
        : "This decision could not be recorded right now. Try again.";
}

function cardStateForRequest(
    status: ApprovalRequestView["status"],
): ApprovalCardState {
    switch (status) {
        case "pending":
            return "request";
        case "approved":
            return "done";
        case "denied":
            return "denied";
        case "superseded":
            return "superseded";
    }
}

/**
 * Derives neutral ApprovalCard props solely from typed approval copy without action-specific branching.
 * Outcomes are listed as alternative then requested action, or requested action then decline; only the
 * requested action can become a standing permission, offered beside it and never as an outcome of its own.
 */
export function approvalCardPresentation(view: ApprovalRequestView): {
    title: string;
    state: ApprovalCardState;
    statusLabel?: string;
    options: ApprovalCardOption<ApprovalChoice>[];
} {
    const actionCopy = approvalActionCopy[view.action];
    const alternativeCopy = view.alternative
        ? approvalActionCopy[view.alternative]
        : null;
    const disabledReason =
        view.status === "pending" && view.block
            ? approvalBlockCopy(view.block)
            : undefined;
    const requested: ApprovalCardOption<ApprovalChoice> = {
        value: "once",
        label: actionCopy.label,
        consequence: actionCopy.consequence,
        standing: { value: "always", label: actionCopy.alwaysLabel },
        ...(disabledReason ? { disabledReason } : {}),
    };
    const options: ApprovalCardOption<ApprovalChoice>[] =
        view.status !== "pending"
            ? []
            : alternativeCopy
              ? [
                    {
                        value: "alternative",
                        label: alternativeCopy.label,
                        consequence: alternativeCopy.consequence,
                    },
                    requested,
                ]
              : [
                    requested,
                    {
                        value: "deny",
                        label: actionCopy.declineLabel,
                        consequence: actionCopy.declineConsequence,
                    },
                ];

    return {
        title: alternativeCopy
            ? (actionCopy.systemTitle ?? actionCopy.label)
            : `${actionCopy.label}?`,
        state: cardStateForRequest(view.status),
        ...(view.status !== "pending"
            ? { statusLabel: approvalOutcomeText(view) }
            : {}),
        options,
    };
}
