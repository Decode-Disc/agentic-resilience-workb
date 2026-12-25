import type { api } from "@convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

import { Badge } from "@/components/ui/badge";
import {
    Empty,
    EmptyDescription,
    EmptyHeader,
    EmptyTitle,
} from "@/components/ui/empty";
import { evidenceStatusCopy } from "@/lib/presentation/research-copy";

type EvidenceSummary = FunctionReturnType<typeof api.evidenceMatrix.getSummary>;

/** Read-only counts above the evidence matrix. */
export function EvidenceCoverageSummary({
    summary,
}: {
    summary: EvidenceSummary;
}) {
    const status =
        summary.lifecycleState === "evidence_ready"
            ? evidenceStatusCopy.ready
            : summary.executionMode === "unavailable"
              ? evidenceStatusCopy.unavailable
              : evidenceStatusCopy.preparing;
    const hasRetrievalLimits =
        summary.frozenSources.partial > 0 || summary.frozenSources.failed > 0;

    return (
        <section aria-label="Inventory summary" className="space-y-3">
            <div className="surface-floating p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-micro text-brand-purple">
                            {status.eyebrow}
                        </p>
                        <h2 className="mt-1 text-section">{status.title}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                            {status.description}
                        </p>
                    </div>
                    {summary.isShowcase ? (
                        <Badge variant="secondary">Showcase evidence</Badge>
                    ) : null}
                </div>
            </div>

            {summary.executionMode === "unavailable" ? (
                <div
                    role="status"
                    className="rounded-xl border border-review/30 bg-review/10 p-4">
                    <p className="text-sm font-medium text-foreground">
                        Assertion extraction is not available for this dossier
                        yet
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        Your approved documents are preserved. No assertions
                        were produced, and no assessment is available. Close
                        Inventory, then open Overview to inspect the dossier’s
                        status.
                    </p>
                </div>
            ) : null}

            {hasRetrievalLimits ? (
                <div
                    role="status"
                    className="rounded-xl border border-review/30 bg-review/10 p-4">
                    <p className="text-sm font-medium text-foreground">
                        Some documents could not be fully retrieved
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {summary.frozenSources.partial > 0
                            ? `${summary.frozenSources.partial} ${summary.frozenSources.partial === 1 ? "document was" : "documents were"} only partly retrieved.`
                            : ""}{" "}
                        {summary.frozenSources.failed > 0
                            ? `${summary.frozenSources.failed} document${summary.frozenSources.failed === 1 ? "" : "s"} could not be retrieved.`
                            : ""}{" "}
                        Available evidence remains visible below.
                    </p>
                </div>
            ) : null}

            <dl className="grid gap-3 sm:grid-cols-3">
                <div className="surface-panel p-4">
                    <dt className="text-xs text-muted-foreground">
                        Assertions available
                    </dt>
                    <dd className="mt-1 text-xl font-medium">
                        {summary.claimCount}
                    </dd>
                </div>
                <div className="surface-panel p-4">
                    <dt className="text-xs text-muted-foreground">
                        Questions with assertions
                    </dt>
                    <dd className="mt-1 text-xl font-medium">
                        {summary.questionCoverage.covered} /{" "}
                        {summary.questionCoverage.total}
                    </dd>
                </div>
                <div className="surface-panel p-4">
                    <dt className="text-xs text-muted-foreground">
                        Documents reviewed
                    </dt>
                    <dd className="mt-1 text-xl font-medium">
                        {summary.frozenSources.accepted}
                        <span className="text-xs text-muted-foreground">
                            {" "}
                            accepted
                        </span>
                    </dd>
                </div>
            </dl>

            {summary.claimCount === 0 &&
            summary.lifecycleState === "evidence_ready" ? (
                <Empty className="surface-panel min-h-36 p-6">
                    <EmptyHeader>
                        <EmptyTitle>No evidence assertions</EmptyTitle>
                        <EmptyDescription>
                            Extraction completed without a usable assertion in
                            this dossier.
                        </EmptyDescription>
                    </EmptyHeader>
                </Empty>
            ) : null}
        </section>
    );
}
