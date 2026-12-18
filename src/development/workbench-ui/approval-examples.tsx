import type { Id } from "@convex/_generated/dataModel";
import type {
    ApprovalAction,
    ApprovalChoice,
    ApprovalRequestView,
} from "@convex/execution/approvalContracts";
import { useState } from "react";
import { ApprovalCard } from "@/components/chat/approval-card";
import { approvalCardPresentation } from "@/lib/presentation/approvals";

/** Illustrative approval requests, keyed by the request id an assistant message carries in its approval part. */
const requests: Record<
    string,
    { action: ApprovalAction; alternative: ApprovalAction | null }
> = {
    "preview-time-limit": {
        action: "continue_sources_preparation",
        alternative: "settle_sources_preparation",
    },
    "preview-pause": { action: "pause_research", alternative: null },
};

/** Renders an approval card through the production presentation; a choice is recorded locally only. */
export function PreviewApproval({ requestId }: { requestId: string }) {
    const request = requests[requestId];
    const [choice, setChoice] = useState<ApprovalChoice>();
    if (!request) return null;
    const applied =
        choice === "alternative" ? request.alternative : request.action;
    const view: ApprovalRequestView = {
        id: requestId as Id<"approvalRequests">,
        runId: "preview-run" as Id<"researchRuns">,
        action: request.action,
        alternative: request.alternative,
        requestedBy: { type: "system" },
        status: !choice ? "pending" : choice === "deny" ? "denied" : "approved",
        block: null,
        decision:
            choice && choice !== "deny" && applied
                ? {
                      choice,
                      via: "card",
                      decidedBy: { type: "system" },
                      decidedAt: 0,
                      outcome: { kind: "applied", action: applied },
                  }
                : choice === "deny"
                  ? {
                        choice,
                        via: "card",
                        decidedBy: { type: "system" },
                        decidedAt: 0,
                        outcome: { kind: "none" },
                    }
                  : null,
        grantActive: choice === "always",
        createdAt: 0,
    };
    const presentation = approvalCardPresentation(view);
    return (
        <ApprovalCard
            title={presentation.title}
            state={presentation.state}
            statusLabel={presentation.statusLabel}
            options={presentation.options}
            onChoose={setChoice}
            receiptAction={
                choice === "always"
                    ? {
                          label: "Stop allowing",
                          onSelect: () => setChoice(undefined),
                      }
                    : undefined
            }
        />
    );
}
