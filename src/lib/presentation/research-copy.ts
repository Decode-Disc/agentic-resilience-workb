import type { api } from "@convex/_generated/api";
import type { Doc } from "@convex/_generated/dataModel";
import { phaseName } from "@convex/domain/agentIdentities";
import { dimensionLabel as domainDimensionLabel } from "@convex/domain/researchPlan";
import { hasAnalystSourceProvenance } from "@convex/domain/sourceSelectionPolicy";
import { MAX_RESEARCH_REQUEST_CHARACTERS } from "@convex/resourcePolicy";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { convexErrorCode } from "@/lib/convex-error";
import { sourcesPhaseState } from "@/lib/presentation/sources-phase-state";

export type CoveragePreset = FunctionArgs<
    typeof api.framing.confirmCompany
>["coveragePreset"];

export const coveragePresetOptions: ReadonlyArray<{
    value: CoveragePreset;
    label: string;
    description: string;
}> = [
    {
        value: "balanced",
        label: "Balanced",
        description: "A measured mix of first-party and independent sources.",
    },
    {
        value: "first_party_depth",
        label: "First-party depth",
        description: "Prioritize filings and issuer material.",
    },
    {
        value: "independent_scrutiny",
        label: "Independent scrutiny",
        description: "Prioritize external challenge and counter-evidence.",
    },
];

type RunProjection = NonNullable<
    FunctionReturnType<typeof api.researchRuns.getMine>
>;
type LifecycleState = RunProjection["lifecycleState"];
type ExecutionStatus = RunProjection["executionStatus"];
type RunEvent = FunctionReturnType<
    typeof api.researchRuns.listMyEvents
>[number];
type Source = Doc<"sources">;
type FilingKind = NonNullable<
    NonNullable<
        FunctionReturnType<typeof api.sourcesWorkspace.listSources>
    >[number]["filingKind"]
>;
type AdminCheckpointEvent = FunctionReturnType<
    typeof api.adminOperations.get
>["checkpoints"][number];

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : "";
}

function manualSourceErrorCode(error: unknown): string | null {
    if (typeof error !== "object" || error === null || !("data" in error)) {
        return null;
    }
    const data = error.data;
    if (
        typeof data !== "object" ||
        data === null ||
        !("area" in data) ||
        data.area !== "manual_source_intake" ||
        !("code" in data) ||
        typeof data.code !== "string"
    ) {
        return null;
    }
    return data.code;
}

/**
 * Converts access-code failures into the limited information a visitor needs.
 */
export function accessCodeErrorMessage(error: unknown): string {
    const message = errorText(error);
    if (message.includes("Too many access code attempts")) {
        return "Too many attempts. Please wait before trying again.";
    }
    if (message.includes("Access code is not available")) {
        return "That access code is invalid or no longer available.";
    }
    return "We couldn't verify that access code. Try again.";
}

/** Keeps company-resolution failures useful without exposing backend details. */
export function companyLookupErrorMessage(error: unknown): string {
    if (errorText(error).includes("Company could not be resolved")) {
        return "We couldn't find an exact public company match. Try its current name or ticker.";
    }
    return "We couldn't verify that company. Try again.";
}

const requestLimit = MAX_RESEARCH_REQUEST_CHARACTERS.toLocaleString("en");

/** What the start screen says about the question's length: a count near the limit, a correction above it. */
export function researchRequestLengthNotice(length: number) {
    if (length < MAX_RESEARCH_REQUEST_CHARACTERS * 0.9) return null;
    return {
        count: `${length.toLocaleString("en")} / ${requestLimit}`,
        correction:
            length > MAX_RESEARCH_REQUEST_CHARACTERS
                ? `Shorten your question to ${requestLimit} characters or fewer to continue.`
                : null,
    };
}

/** Explains why a dossier could not be created; retrying is offered only when the same request could succeed. */
export function dossierStartErrorMessage(error: unknown): string {
    if (convexErrorCode(error) === "message_capacity")
        return `Your question is too long to start a dossier. Go back and shorten it to ${requestLimit} characters or fewer.`;
    const sourceMessage = sourceAddErrorMessage(error);
    return sourceMessage === unexplainedSourceFailure
        ? "We couldn't start this research dossier. Try again."
        : sourceMessage;
}

const unexplainedSourceFailure = "We couldn't add that document. Try again.";

/** Translates source intake failures without exposing backend configuration. */
export function sourceAddErrorMessage(error: unknown): string {
    const code = manualSourceErrorCode(error);
    if (code === "duplicate_source") {
        return "This document is already in this dossier.";
    }
    if (code === "candidate_limit") {
        return "This dossier has reached its document review limit. Review the existing search results before continuing.";
    }
    if (code === "intake_rate_limited") {
        return "Too many documents were added at once. Wait a moment before trying again.";
    }
    if (code === "preparation_expired") {
        return "This reference expired. Add this document again before starting the dossier.";
    }
    if (code === "dossier_not_accepting_sources") {
        return "This dossier isn't accepting new documents at this stage.";
    }
    if (code === "stale_execution") {
        return "The dossier changed while this document was being added. Refresh and try again.";
    }
    if (code === "not_authenticated" || code === "not_authorized") {
        return "Your access to this dossier could not be verified. Refresh and try again.";
    }
    if (
        code === "invalid_url" ||
        code === "https_required" ||
        code === "credentials_not_allowed" ||
        code === "custom_port_not_allowed" ||
        code === "non_public_destination"
    ) {
        return "Enter a valid public document link beginning with https://.";
    }
    if (code === "not_found" || code === "dns_failed") {
        return "We couldn't find that public document. Check the link and try again.";
    }
    if (code === "access_blocked") {
        return "That document does not allow public access. Try another public link.";
    }
    if (code === "unsupported_content_type") {
        return "That link is not a supported public page or PDF.";
    }
    if (code === "response_too_large") {
        return "That document is too large to inspect in this prototype.";
    }
    if (code === "redirect_limit") {
        return "That link redirects too many times. Use the final public document link.";
    }
    if (
        code === "request_timeout" ||
        code === "connection_failed" ||
        code === "upstream_rate_limited" ||
        code === "upstream_unavailable"
    ) {
        return "That document is temporarily unavailable. Try again.";
    }
    if (errorText(error).includes("source candidate limit")) {
        return "This dossier has reached its document review limit. Review the existing search results before continuing.";
    }
    return unexplainedSourceFailure;
}

const lifecycleLabels = {
    sources_prepared:
        "Preparation complete — investigation is not available yet",
    framing: "Framing research",
    draft: "Preparing research",
    checking_public_evidence: "Checking public evidence",
    awaiting_evidence_sufficiency_review: "Review evidence coverage",
    discovering_sources: "Gathering public documents",
    awaiting_source_review: "Review document set",
    corpus_approved: "Document set approved",
    extracting_evidence: "Reviewing evidence passages",
    evidence_ready: "Evidence ready for assessment",
    assessing_dimensions: "Preparing dimension assessments",
    awaiting_assessment_review: "Review dimension assessments",
    completed: "Research dossier complete",
} satisfies Record<LifecycleState, string>;

const executionLabels = {
    idle: "Ready",
    running: "In progress",
    paused: "Waiting for review",
    failed: "Needs attention",
    cancelled: "Stopped",
    completed: "Complete",
} satisfies Record<ExecutionStatus, string>;

// Tailwind resolves utilities from literal source text, so these class names
// are written out in full. Composing them from a color name at runtime emits
// classes that never reach the stylesheet.
type DossierTone =
    | "success"
    | "accent"
    | "review"
    | "destructive"
    | "dashed"
    | "ink";

const eventLabels = {
    run_created: "Research dossier created",
    run_transitioned: "Research advanced",
    run_failed: "Research needs attention",
    run_cancelled: "Research stopped",
    run_retried: "Research resumed",
    company_confirmed: "Company confirmed",
    evidence_sufficiency_evaluated: "Evidence coverage checked",
    research_plan_created: "Research focus prepared",
    source_discovery_progress: "Public documents reviewed",
    source_recovery_started: "Searching for additional documents",
    source_recovery_completed: "Search for documents finished",
    source_preparation_progress: "Documents checked",
    source_preparation_completed: "Document checks finished",
    corpus_revision_approved: "Document set approved",
    corpus_revision_started: "New document revision started",
    evidence_source_progress: "Evidence document reviewed",
    claim_generation_paused: "Assertion extraction paused",
    evidence_ready: "Evidence ready",
} satisfies Record<RunEvent["type"], string>;

export const addedByAnalystLabel = "Added by analyst";

const sourceOriginLabels = {
    sec: "SEC filing",
    exa: "Public web source",
    analyst_url: addedByAnalystLabel,
} satisfies Record<Source["origin"], string>;

const secFilingKindLabels = {
    regulatory_annual: "Annual report",
    regulatory_interim: "Interim report",
    regulatory_material: "Material event filing",
    regulatory_proxy: "Proxy filing",
    regulatory_ownership: "Ownership filing",
    regulatory_registration: "Registration filing",
    regulatory_other: "Other regulatory filing",
} satisfies Record<FilingKind, string>;

/** Returns an analyst-readable stage label for a persisted lifecycle value. */
export function lifecycleLabel(state: LifecycleState): string {
    return lifecycleLabels[state];
}

/** Returns an analyst-readable execution label. */
export function executionLabel(status: ExecutionStatus): string {
    return executionLabels[status];
}

/** Returns a stable milestone label without exposing event keys. */
export function eventLabel(type: RunEvent["type"]): string {
    return eventLabels[type];
}

/** Translates source provenance codes at the analyst presentation boundary. */
export function sourceOriginLabel(
    source: Pick<Source, "origin" | "category">,
): string {
    return sourceOriginLabels[
        hasAnalystSourceProvenance(source) ? "analyst_url" : source.origin
    ];
}

export function secFilingKindLabel(filingKind: FilingKind): string {
    return secFilingKindLabels[filingKind];
}

/** Returns the analyst-readable label for an assessment dimension key. */
export function dimensionLabel(key: string): string {
    return domainDimensionLabel(
        key as Parameters<typeof domainDimensionLabel>[0],
    );
}

type EvidenceClaimListItem = FunctionReturnType<
    typeof api.evidenceMatrix.listClaims
>["page"][number];
type EvidenceClaimDetail = FunctionReturnType<
    typeof api.evidenceMatrix.getClaimDetail
>;
type ClaimClassification = EvidenceClaimListItem["classification"];
type ClaimPolicy = NonNullable<EvidenceClaimListItem["policy"]>;
type ClaimProcessing = EvidenceClaimListItem["processing"];
type EvidenceRelation = EvidenceClaimDetail["evidence"][number]["relation"];

const claimClassificationLabels = {
    Fact: "Fact",
    Inference: "Inference",
    Hypothesis: "Hypothesis",
    Unknown: "Unknown",
} satisfies Record<ClaimClassification, string>;

const claimPolicyLabels = {
    pass: "Passed evidence review",
    needs_review: "Needs additional evidence review",
    blocked: "Blocked by evidence rules",
} satisfies Record<ClaimPolicy, string>;

const claimProcessingLabels = {
    complete: "Evidence ready",
    partial: "Partial evidence",
    failed: "Evidence retrieval failed",
    in_progress: "Evidence retrieval in progress",
} satisfies Record<ClaimProcessing, string>;

const evidenceRelationLabels = {
    supporting: "Supports this assertion",
    counter: "Counters this assertion",
    context: "Context for this assertion",
} satisfies Record<EvidenceRelation, string>;

/** Returns the analyst-facing classification label for a persisted claim value. */
export function claimClassificationLabel(
    classification: ClaimClassification,
): string {
    return claimClassificationLabels[classification];
}

/** Translates a persisted claim evidence-policy result for review display. */
export function claimPolicyLabel(
    policy: ClaimPolicy | undefined,
): string | null {
    return policy ? claimPolicyLabels[policy] : null;
}

/** Translates the persisted evidence-retrieval state of a claim. */
export function claimProcessingLabel(processing: ClaimProcessing): string {
    return claimProcessingLabels[processing];
}

/** Explains how a cited passage relates to its claim. */
export function evidenceRelationLabel(relation: EvidenceRelation): string {
    return evidenceRelationLabels[relation];
}

/** Renders a reproducible locator summary without exposing storage internals. */
export function locatorLabel(
    locator: EvidenceClaimDetail["evidence"][number]["locator"],
): string {
    if (locator.kind === "pdf") {
        return locator.pageNumber
            ? `PDF page ${locator.pageNumber}`
            : "PDF document";
    }
    return "Web page";
}

interface EvidenceStatusCopy {
    eyebrow: string;
    title: string;
    description: string;
}

/** Analyst-safe state copy for the read-only evidence matrix. */
export const evidenceStatusCopy = {
    ready: {
        eyebrow: "Evidence review",
        title: "Evidence is ready for review",
        description:
            "Assertions below cite exact public passages from the retained documents.",
    },
    preparing: {
        eyebrow: "Evidence review",
        title: "Evidence is being prepared",
        description:
            "Assertions will appear here once extraction and evidence review finish.",
    },
    unavailable: {
        eyebrow: "Evidence review",
        title: "Evidence is temporarily unavailable",
        description:
            "Assertion extraction is not available for this dossier right now. Your approved documents are preserved for when preparation can continue.",
    },
    failed: {
        eyebrow: "Evidence review",
        title: "Evidence could not be prepared",
        description:
            "Your approved document set is preserved. Review Documents to inspect the collection before trying again.",
    },
} satisfies Record<
    "ready" | "preparing" | "unavailable" | "failed",
    EvidenceStatusCopy
>;

const providerServiceLabels: Record<string, string> = {
    sec: "SEC public filings",
    exa: "Independent web discovery",
    url_metadata: "Public URL inspection",
    firecrawl: "Firecrawl page reader",
};

const providerStatusLabels: Record<string, string> = {
    started: "In progress",
    succeeded: "Completed",
    partial: "Completed with rejected results",
    failed: "Failed",
};

const providerOperationLabels: Record<string, string> = {
    resolve_company: "Company lookup",
    revalidate_company: "Company verification",
    refresh_filing_index: "SEC filing index update",
    resolve_company_website: "Company website lookup",
    search: "Search",
    inspect_launch_manual_source: "Reference inspection",
    scrape_page: "Page reading",
    first_reply: "First reply",
};

const providerErrorLabels: Record<string, string> = {
    exa_not_configured: "Configuration missing",
    sec_not_configured: "Configuration missing",
    invalid_provider_response: "Provider response rejected",
    stale_execution: "Result arrived after the run stopped",
    ExaLogicalTimeoutError: "Provider timed out",
    WebsiteResolutionTimeoutError: "Website lookup timed out",
    SecTimeoutError: "SEC request timed out",
};

export function providerServiceLabel(service: string): string {
    return providerServiceLabels[service] ?? "External provider";
}

export function providerStatusLabel(status: string): string {
    return providerStatusLabels[status] ?? "Unknown status";
}

/** Distinguishes an observed response from an unconfirmed dispatch in protected operations. */
export function providerDispatchLabel(
    outcome?: "not_dispatched" | "response_received" | "unknown",
): string {
    if (outcome === "not_dispatched") return "Not dispatched";
    if (outcome === "response_received") return "Response received";
    return "Dispatch outcome unconfirmed";
}

export function providerOperationLabel(operation: string): string {
    return providerOperationLabels[operation] ?? "Provider operation";
}

export function providerErrorLabel(errorCode: string): string {
    return providerErrorLabels[errorCode] ?? "Provider attempt needs review";
}

const checkpointLabels: Record<AdminCheckpointEvent["checkpoint"], string> = {
    evidence_sufficiency_review: "Evidence coverage review",
    source_review: "Document review",
    assessment_review: "Assessment review",
};

const checkpointDecisionLabels: Record<
    AdminCheckpointEvent["decision"],
    string
> = {
    approved: "Approved",
    recheck: "Recheck requested",
    force_continue: "Continued despite missing evidence",
    complete_insufficient: "Closed as insufficient",
};

/** Names the human review checkpoint recorded for a dossier. */
export function checkpointLabel(
    checkpoint: AdminCheckpointEvent["checkpoint"],
): string {
    return checkpointLabels[checkpoint];
}

/** Names a recorded human decision without exposing its stored key. */
export function checkpointDecisionLabel(
    decision: AdminCheckpointEvent["decision"],
): string {
    return checkpointDecisionLabels[decision];
}

/** Dossier execution is distinct from the current research phase and analyst approval. */
export function dossierStatus(
    run: Pick<RunProjection, "executionStatus" | "lifecycleState"> &
        Partial<
            Pick<
                RunProjection,
                "pauseReason" | "completionOutcome" | "sourcesPhase"
            >
        >,
): {
    label: string;
    tone: DossierTone;
    running?: boolean;
} {
    if (run.executionStatus === "failed")
        return { label: "Needs attention", tone: "destructive" };
    if (run.executionStatus === "cancelled")
        return { label: "Stopped", tone: "ink" };
    if (
        run.executionStatus === "paused" &&
        run.pauseReason === "execution_interrupted"
    )
        return { label: "Interrupted", tone: "dashed" };
    if (
        run.executionStatus === "paused" &&
        run.pauseReason === "sources_time_limit"
    )
        return { label: "Decision needed", tone: "review" };
    if (run.executionStatus === "paused")
        return run.pauseReason === "analyst"
            ? { label: "Paused", tone: "ink" }
            : run.pauseReason === "claim_generation_unavailable"
              ? { label: "Blocked", tone: "dashed" }
              : { label: "Review needed", tone: "review" };
    if (run.executionStatus === "running")
        return { label: "In progress", tone: "accent", running: true };
    if (run.lifecycleState === "framing")
        return { label: phaseName("framing"), tone: "ink" };
    if (run.completionOutcome === "insufficient_public_evidence")
        return { label: "Limited material", tone: "dashed" };
    if (
        run.lifecycleState === "sources_prepared" &&
        run.executionStatus === "idle"
    ) {
        const label =
            run.sourcesPhase === "completed"
                ? "Preparation complete"
                : run.sourcesPhase === "completed_with_limits"
                  ? "Preparation with limits"
                  : run.sourcesPhase === "ended_without_material"
                    ? "No usable material"
                    : undefined;
        if (!label || !run.sourcesPhase)
            return {
                label: `${phaseName("sourcePreparation")} handoff recorded`,
                tone: "ink",
            };
        // The Sources stage owns this tone; a muted stage reads as dashed in the badge.
        const { tone } = sourcesPhaseState[run.sourcesPhase];
        return { label, tone: tone === "muted" ? "dashed" : tone };
    }
    return {
        label: run.executionStatus === "completed" ? "Complete" : "Ready",
        tone: "success",
    };
}
