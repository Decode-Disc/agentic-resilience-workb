import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import type { ApprovalChoice } from "@convex/execution/approvalContracts";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { ApprovalCard } from "@/components/chat/approval-card";
import { Skeleton } from "@/components/ui/skeleton";
import {
    approvalBlockCopy,
    approvalCardPresentation,
    approvalDecisionFeedback,
} from "@/lib/presentation/approvals";

function refusalCode(error: unknown) {
    return error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data &&
        "code" in error.data
        ? String(error.data.code)
        : undefined;
}

/** The DOM id of a request's card, so another surface can bring the decision into view. */
export function approvalCardElementId(requestId: Id<"approvalRequests">) {
    return `approval-${requestId}`;
}

/** Connects one approval request record to the neutral ApprovalCard and Convex approval actions. */
export function ConnectedApprovalCard({
    requestId,
    className,
}: {
    requestId: Id<"approvalRequests">;
    className?: string;
}) {
    const view = useQuery(api.execution.approvals.get, { requestId });
    const decide = useMutation(api.execution.approvals.decide);
    const revokeGrant = useMutation(api.execution.approvals.revokeGrant);
    const [pending, setPending] = useState(false);
    const [feedback, setFeedback] = useState<string | null>(null);

    if (view === undefined) {
        // Mirrors the pending card: header band, two numbered outcomes and the confirmation row.
        return (
            <div
                id={approvalCardElementId(requestId)}
                role="status"
                aria-label="Loading approval request"
                className="overflow-hidden rounded-xl border border-divider bg-card">
                <div className="flex items-center gap-2 border-b border-divider px-3 py-2">
                    <Skeleton className="size-4 shrink-0" />
                    <Skeleton className="h-4 w-1/2" />
                </div>
                <div className="flex flex-col gap-3 p-3.5">
                    {[0, 1].map((row) => (
                        <div key={row} className="flex gap-2.5">
                            <Skeleton className="size-[18px] shrink-0" />
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                                <Skeleton className="h-3.5 w-1/3" />
                                <Skeleton className="h-3 w-5/6" />
                            </div>
                        </div>
                    ))}
                </div>
                <div className="flex justify-end border-t border-divider px-3 py-2">
                    <Skeleton className="h-8 w-40" />
                </div>
            </div>
        );
    }
    if (view === null) {
        return null;
    }

    const presentation = approvalCardPresentation(view);
    const appliedAction =
        view.decision?.outcome.kind === "applied"
            ? view.decision.outcome.action
            : view.action;
    const canRevoke =
        view.status === "approved" &&
        view.decision?.choice === "always" &&
        view.grantActive;

    const handleChoose = async (choice: ApprovalChoice) => {
        setPending(true);
        setFeedback(null);
        try {
            await decide({ requestId, choice });
        } catch (caught) {
            const code = refusalCode(caught);
            setFeedback(approvalDecisionFeedback(code ?? null));
        } finally {
            setPending(false);
        }
    };

    const handleRevoke = async () => {
        setPending(true);
        setFeedback(null);
        try {
            await revokeGrant({
                runId: view.runId,
                action: appliedAction,
            });
        } catch (caught) {
            const code = refusalCode(caught);
            setFeedback(
                code
                    ? approvalBlockCopy(code)
                    : "That permission could not be updated. Your saved dossier is unchanged. Try again.",
            );
        } finally {
            setPending(false);
        }
    };

    return (
        <div id={approvalCardElementId(requestId)} className={className}>
            <ApprovalCard
                title={presentation.title}
                state={pending ? "running" : presentation.state}
                statusLabel={
                    pending ? "Applying choice..." : presentation.statusLabel
                }
                options={presentation.options}
                onChoose={(choice) => void handleChoose(choice)}
                receiptAction={
                    canRevoke
                        ? {
                              label: "Stop allowing",
                              onSelect: () => void handleRevoke(),
                          }
                        : undefined
                }
            />
            {feedback && (
                <p role="status" className="mt-2 text-xs text-muted-foreground">
                    {feedback}
                </p>
            )}
        </div>
    );
}
