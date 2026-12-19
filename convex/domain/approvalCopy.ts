import { agentName } from "@convex/domain/agentIdentities";
import type {
    ApprovalAction,
    ApprovalDecision,
    ApprovalRequestView,
} from "@convex/execution/approvalContracts";

export type ApprovalActionCopy = {
    label: string;
    consequence: string;
    alwaysLabel: string;
    /** The outcome of declining a request that names no alternative, stated as what stays true. */
    declineLabel: string;
    declineConsequence: string;
    grantedLabel: string;
    /** System notice title, also used by cards presenting alternative actions. */
    systemTitle: string | null;
};

/** Card and receipt wording for every typed approval action; consumers never branch on action ids. */
export const approvalActionCopy: Record<ApprovalAction, ApprovalActionCopy> = {
    pause_research: {
        label: "Pause research",
        consequence:
            "Suspends research progression after any in-flight step settles while keeping the conversation open.",
        alwaysLabel: "Always pause",
        declineLabel: "Keep research running",
        declineConsequence: "Nothing changes; research continues as it is.",
        grantedLabel: "Pause research automatically",
        systemTitle: null,
    },
    resume_research: {
        label: "Resume research",
        consequence:
            "Continues paused research from the saved state while preserving prior decisions.",
        alwaysLabel: "Always resume",
        declineLabel: "Keep research paused",
        declineConsequence: "Research stays paused at its saved state.",
        grantedLabel: "Resume research automatically",
        systemTitle: null,
    },
    continue_sources_preparation: {
        label: "Continue preparation",
        consequence:
            "Keeps gathering documents in another preparation window, using more of this dossier's research capacity.",
        alwaysLabel: "Always continue",
        declineLabel: "Don't continue",
        declineConsequence: "No further documents are gathered for now.",
        grantedLabel: "Continue preparation automatically",
        systemTitle: `The ${agentName("sources")} reached its time limit`,
    },
    settle_sources_preparation: {
        label: "Use what's prepared",
        consequence:
            "Finishes preparation with the documents already captured and records what it did not cover.",
        alwaysLabel: "Always use what's prepared",
        declineLabel: "Not yet",
        declineConsequence: "The prepared material is not handed off for now.",
        grantedLabel: "Use what's prepared automatically",
        systemTitle: `The ${agentName("sources")} needs a decision`,
    },
};

/** Formats the recorded human or standing decision separately from whether an effect ran. */
export function approvalDecisionText(
    action: ApprovalAction,
    decision: ApprovalDecision,
): string {
    const label = approvalActionCopy[action].label;
    switch (decision.choice) {
        case "always":
            return `${decision.outcome.kind === "applied" ? approvalActionCopy[decision.outcome.action].label : label}: always for this dossier`;
        case "once":
            return `${label}: once`;
        case "alternative":
            return decision.outcome.kind === "applied"
                ? `${label}: chose ${approvalActionCopy[decision.outcome.action].label}`
                : `${label}: chose alternative`;
        case "deny":
            return `${label}: denied`;
    }
}

/** Formats an approval request's current state, distinguishing pending/non-applied requests from applied effects. */
export function approvalOutcomeText(view: ApprovalRequestView): string {
    const label = approvalActionCopy[view.action].label;
    switch (view.status) {
        case "pending":
            return `Approval requested: ${label}.`;
        case "superseded":
            return `Superseded: ${label} was not applied.`;
        case "denied":
            return `Not applied: ${label}.`;
        case "approved": {
            if (view.decision?.outcome.kind === "applied") {
                const appliedLabel =
                    approvalActionCopy[view.decision.outcome.action].label;
                return view.decision.via === "grant"
                    ? `Applied automatically for this dossier: ${appliedLabel}.`
                    : `Applied: ${appliedLabel}.`;
            }
            return "Approved: no action was applied.";
        }
    }
}

function lowerFirst(text: string): string {
    return text.charAt(0).toLowerCase() + text.slice(1);
}

/** The conversation notice for a request the system raised: what happened, then the choice or what a standing permission applied. */
export function approvalNoticeText(view: ApprovalRequestView): string {
    const copy = approvalActionCopy[view.action];
    const title = copy.systemTitle ?? copy.label;
    if (view.status !== "pending")
        return `${title}. ${approvalOutcomeText(view)}`;
    return view.alternative
        ? `${title}. Choose whether to ${lowerFirst(copy.label)} or ${lowerFirst(approvalActionCopy[view.alternative].label)}.`
        : `${title}. ${approvalOutcomeText(view)}`;
}
