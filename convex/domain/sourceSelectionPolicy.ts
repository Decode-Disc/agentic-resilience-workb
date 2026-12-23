import {
    type SOURCE_COVERAGE_ROLES,
    sourceCoverageRoleValidator,
} from "./sourceCoverageRole";

export {
    SOURCE_COVERAGE_ROLES,
    sourceCoverageRoleValidator,
} from "./sourceCoverageRole";

import { type Infer, v } from "convex/values";
import type { SourceComparisonDisposition } from "./sourceComparison";
import type { SourceQualification } from "./sourceQualification";

/**
 * Category of a document first recorded while framing. A filing the analyst supplied is read
 * through SEC, so its origin names the SEC channel and its category keeps the analyst provenance.
 */
export function framingSourceCategory(
    origin: string,
    provenance: "analyst" | "exa_search_result",
) {
    return provenance === "analyst" && origin === "sec"
        ? ("analyst_supplied" as const)
        : ("public_context" as const);
}

/** An analyst-supplied filing retains its analyst provenance after SEC confirmation. */
export function hasAnalystSourceProvenance(source: {
    origin: string;
    category: string;
}) {
    return (
        source.origin === "analyst_url" ||
        source.category === "analyst_supplied"
    );
}

const SOURCE_SELECTION_POLICY_VERSION = "source-selection-v14";

const SOURCE_FAMILIES = [
    "regulatory",
    "investor_relations",
    "official_product",
    "official_commercial",
    "counter_evidence",
    "official_security",
    "independent_analysis",
] as const;

export const SOURCE_DOCUMENT_KINDS = [
    "regulatory_annual",
    "regulatory_interim",
    "regulatory_material",
    "regulatory_proxy",
    "regulatory_ownership",
    "regulatory_registration",
    "regulatory_other",
    "earnings_release",
    "investor_presentation",
    "earnings_transcript",
    "official_product_documentation",
    "official_integration_documentation",
    "official_pricing",
    "official_commercial_terms",
    "official_security_documentation",
    "independent_analysis",
    "news_reporting",
    "partner_evidence",
    "community_content",
    "search_or_index",
    "unverified_counter_evidence",
    "unknown",
] as const;

export const SOURCE_AUTHORITY_TIERS = [
    "regulator_primary",
    "company_primary",
    "company_hosted_ir",
    "institutional_independent",
    "qualified_partner",
    "unverified",
    "analyst_supplied",
] as const;

export const sourceFamilyValidator = v.union(
    ...SOURCE_FAMILIES.map((value) => v.literal(value)),
);
export const sourceDocumentKindValidator = v.union(
    ...SOURCE_DOCUMENT_KINDS.map((value) => v.literal(value)),
);
export const sourceAuthorityTierValidator = v.union(
    ...SOURCE_AUTHORITY_TIERS.map((value) => v.literal(value)),
);

export type SourceCoverageRole = (typeof SOURCE_COVERAGE_ROLES)[number];

const selectionContributionsValidator = v.array(
    v.object({
        key: v.string(),
        basis: v.union(
            v.literal("inspected_content"),
            v.literal("discovery_metadata"),
        ),
        kind: v.union(
            v.literal("documentary_role"),
            v.literal("report_candidate"),
            v.literal("filing_candidate"),
            v.literal("publisher"),
            v.literal("document_candidate"),
        ),
        role: v.optional(sourceCoverageRoleValidator),
        reportingPeriodEnd: v.optional(v.string()),
    }),
);
export const sourceSelectionRationaleValidator = v.union(
    v.object({
        version: v.literal(1),
        trigger: v.literal("analyst_reference"),
        contributions: selectionContributionsValidator,
    }),
    v.object({
        version: v.literal(1),
        trigger: v.literal("required_role"),
        role: sourceCoverageRoleValidator,
        contributions: selectionContributionsValidator,
    }),
    v.object({
        version: v.literal(1),
        trigger: v.literal("distinct_contribution"),
        contributions: selectionContributionsValidator,
    }),
);
export type SourceDocumentKind = (typeof SOURCE_DOCUMENT_KINDS)[number];
export type SourceAuthorityTier = (typeof SOURCE_AUTHORITY_TIERS)[number];
const SOURCE_SELECTION_REASON_CODES = [
    "added_by_analyst",
    "required_family_coverage",
    "ranked_fill",
    "unrecognized_source_family",
    "not_selected",
    "required_coverage_role",
    "additional_coverage",
    "canonical_duplicate",
    "metadata_duplicate",
    "search_or_index",
    "low_information_document",
    "company_identity_unverified",
    "unverified_publisher",
    "unverified_counter_evidence",
    "qualified_partner_manual_review",
    "no_new_coverage",
    "recommendation_ceiling_reached",
    "integrity_conflict",
] as const;
export const sourceSelectionReasonCodeValidator = v.union(
    ...SOURCE_SELECTION_REASON_CODES.map((code) => v.literal(code)),
);

const SOURCE_EVIDENCE_USAGES = [
    "documentary",
    "historical_only",
    "attributed_argument_only",
    "verification_required",
    "blocked",
] as const;

export const sourceRoleAvailabilityValidator = v.array(
    v.object({
        role: sourceCoverageRoleValidator,
        state: v.union(
            v.literal("available"),
            v.literal("limited"),
            v.literal("not_established"),
        ),
        reasonCodes: v.array(v.string()),
        usage: v.union(
            ...SOURCE_EVIDENCE_USAGES.map((usage) => v.literal(usage)),
        ),
    }),
);
export type SourceRoleAvailability = Infer<
    typeof sourceRoleAvailabilityValidator
>[number];

/** Explicit secondary-source assertions need the same premise check as arguments. */
export function sourceFindingRequiresComparison(
    finding: SourceQualification["findings"][number],
): boolean {
    return (
        ["attributed_argument", "forecast"].includes(finding.kind) ||
        (Boolean(finding.relevance && finding.scope) &&
            finding.role.startsWith("independent_analysis_") &&
            ["asserted_fact", "reported_outcome"].includes(finding.kind))
    );
}

/** Evaluates a finding once so selection, review and evidence use share its restrictions. */
export function sourceFindingUsage(
    finding: SourceQualification["findings"][number],
    roleUsage: SourceRoleAvailability["usage"],
    comparisonOutcome?: SourceComparisonDisposition,
    limitations: SourceQualification["limitations"] = [],
    policyVersion = SOURCE_SELECTION_POLICY_VERSION,
): { usage: SourceRoleAvailability["usage"]; reasonCodes: string[] } {
    const applicable = limitations.filter((limitation) => {
        const scope = limitation.scope;
        if (scope?.kind === "document") return true;
        if (scope?.kind === "roles") return scope.roles.includes(finding.role);
        const keys =
            scope?.kind === "passages"
                ? scope.passageKeys
                : limitation.passages.map((p) => p.passageKey);
        return (
            (scope?.kind !== "passages" ||
                scope.roles === null ||
                scope.roles.includes(finding.role)) &&
            (keys.length === 0 ||
                finding.passages.some((p) => keys.includes(p.passageKey)))
        );
    });
    if (policyVersion === SOURCE_SELECTION_POLICY_VERSION) {
        const conflict = applicable.find(
            (item) => item.code === "no_substantive_content",
        );
        if (conflict)
            return {
                usage: "blocked",
                reasonCodes: [
                    conflict.scope
                        ? "qualification_conflict"
                        : "qualification_scope_unknown",
                ],
            };
    }
    if (finding.dependsOnFlaggedAssertion || roleUsage === "blocked")
        return { usage: "blocked", reasonCodes: [] };
    if (comparisonOutcome === "possible_conflict")
        return {
            usage: "verification_required",
            reasonCodes: ["possible_conflict"],
        };
    if (
        sourceFindingRequiresComparison(finding) &&
        comparisonOutcome !== "no_conflict_observed"
    )
        return {
            usage: "verification_required",
            reasonCodes: ["comparison_required"],
        };
    if (finding.period === "historical" || roleUsage === "historical_only")
        return { usage: "historical_only", reasonCodes: ["historical"] };
    if (finding.kind === "mixed_or_uncertain")
        return {
            usage: "verification_required",
            reasonCodes: ["content_nature_uncertain"],
        };
    if (
        ["asserted_fact", "reported_outcome"].includes(finding.kind) &&
        applicable.some((item) =>
            [
                "factual_conflict",
                "unverified_assertion",
                "dependency_unclear",
            ].includes(item.code),
        )
    )
        return {
            usage: "verification_required",
            reasonCodes: ["unverified_assertion"],
        };
    if (
        ["attributed_argument", "forecast"].includes(finding.kind) &&
        ["documentary", "attributed_argument_only"].includes(roleUsage)
    )
        return { usage: "attributed_argument_only", reasonCodes: [] };
    return { usage: roleUsage, reasonCodes: [] };
}

const ANNUAL_FORMS = new Set(["10-K", "20-F", "40-F"]);
const INTERIM_FORMS = new Set(["10-Q"]);
const MATERIAL_FORMS = new Set(["8-K", "6-K"]);
const OWNERSHIP_FORMS = new Set(["3", "4", "5", "144"]);
const REGISTRATION_FORM_PREFIXES = [
    "S-1",
    "S-3",
    "S-4",
    "S-8",
    "F-1",
    "F-3",
    "F-4",
    "424B",
];

export const secFilingKindValidator = v.union(
    v.literal("regulatory_annual"),
    v.literal("regulatory_interim"),
    v.literal("regulatory_material"),
    v.literal("regulatory_proxy"),
    v.literal("regulatory_ownership"),
    v.literal("regulatory_registration"),
    v.literal("regulatory_other"),
);
export type SecFilingKind = Infer<typeof secFilingKindValidator>;

/** What an SEC filing is, from its form alone; an amendment keeps the kind of its form. */
export function secFilingKind(secForm: string): SecFilingKind {
    const form = secForm.trim().toUpperCase().replace(/\/A$/, "");
    if (ANNUAL_FORMS.has(form)) return "regulatory_annual";
    if (INTERIM_FORMS.has(form)) return "regulatory_interim";
    if (MATERIAL_FORMS.has(form)) return "regulatory_material";
    if (form === "DEF 14A") return "regulatory_proxy";
    if (OWNERSHIP_FORMS.has(form)) return "regulatory_ownership";
    if (REGISTRATION_FORM_PREFIXES.some((prefix) => form.startsWith(prefix)))
        return "regulatory_registration";
    return "regulatory_other";
}
