import type { SourceQualification } from "@convex/domain/sourceQualification";
import { sourceFindingUsage } from "@convex/domain/sourceSelectionPolicy";
import { validatePreparedEvidenceUse } from "@convex/domain/sourceUsage";
import { expect, test } from "vitest";

type Finding = SourceQualification["findings"][number];

const finding: Finding = {
    role: "official_commercial_terms",
    kind: "asserted_fact",
    summary: "Subscription conditions",
    passages: [{ passageKey: "p1", quotation: "Subscription conditions" }],
    period: "current",
    periodPassages: [{ passageKey: "p1", quotation: "Current agreement" }],
    dependsOnFlaggedAssertion: false,
};

test.each([
    [{ dependsOnFlaggedAssertion: true }, "blocked"],
    [{ period: "historical" }, "historical_only"],
    [{ kind: "mixed_or_uncertain" }, "verification_required"],
    [{ kind: "attributed_argument" }, "verification_required"],
    [{}, "documentary"],
] satisfies [
    Partial<Finding>,
    string,
][])("uses a finding with %o as %s", (patch, usage) => {
    expect(
        sourceFindingUsage({ ...finding, ...patch }, "documentary").usage,
    ).toBe(usage);
});

test("scopes restrictions by role and preserves the frozen policy of an approved legacy proposal", () => {
    const limitation = {
        code: "no_substantive_content" as const,
        explanation: "No product description.",
        passages: [],
    };
    const usage = (
        scope?: SourceQualification["limitations"][number]["scope"],
        policy?: string,
    ) =>
        sourceFindingUsage(
            finding,
            "documentary",
            undefined,
            [{ ...limitation, ...(scope ? { scope } : {}) }],
            policy,
        );
    expect(
        usage({ kind: "roles", roles: ["official_product_platform"] }).usage,
    ).toBe("documentary");
    expect(usage({ kind: "document" }).usage).toBe("blocked");
    expect(usage().reasonCodes).toEqual(["qualification_scope_unknown"]);
    expect(usage(undefined, "source-selection-v13").usage).toBe("documentary");
});

test("preserves an independent documentary contribution beside a flagged passage", () => {
    const company = { legalName: "Acme Widgets" };
    const qualification: SourceQualification = {
        companyMatch: "subject",
        companyPassages: [{ passageKey: "p0", quotation: company.legalName }],
        documentKind: "official_product_documentation",
        reportingPeriodEnd: null,
        reportingPeriodPassages: [],
        findings: [
            "Storage and compute are separate.",
            "All customers have eliminated operating costs.",
        ].map((quotation, i) => ({
            role: "official_product_platform",
            kind: "asserted_fact",
            summary: quotation,
            passages: [{ passageKey: `p${i + 1}`, quotation }],
            period: "current" as const,
            periodPassages: [],
            dependsOnFlaggedAssertion: false,
        })),
        limitations: [
            {
                code: "unverified_assertion",
                explanation: "The customer cost claim is not established.",
                passages: [
                    {
                        passageKey: "p2",
                        quotation:
                            "All customers have eliminated operating costs.",
                    },
                ],
            },
        ],
    };
    const roleAvailability = [
        {
            role: "official_product_platform" as const,
            usage: "documentary" as const,
        },
    ];
    expect(
        qualification.findings.map(
            (finding) =>
                sourceFindingUsage(
                    finding,
                    "documentary",
                    undefined,
                    qualification.limitations,
                ).usage,
        ),
    ).toEqual(["documentary", "verification_required"]);
    expect(
        validatePreparedEvidenceUse({
            qualification,
            roleAvailability,
            sourceTitle: "Architecture",
            passage: {
                order: 1,
                exactQuotation: "Storage and compute are separate.",
            },
            statement: "Storage and compute are separate.",
            classification: "Fact",
            relation: "supporting",
        }),
    ).toEqual({ allowed: true, strengthensFactualSupport: true });
    expect(
        validatePreparedEvidenceUse({
            qualification,
            roleAvailability,
            sourceTitle: "Architecture",
            passage: {
                order: 2,
                exactQuotation:
                    "All customers have eliminated operating costs.",
            },
            statement: "All customers have eliminated operating costs.",
            classification: "Fact",
            relation: "supporting",
        }),
    ).toEqual({ allowed: false, reasonCode: "source_usage_restricted" });
    for (const limitation of qualification.limitations)
        limitation.passages = [];
    expect(
        qualification.findings.map(
            (finding) =>
                sourceFindingUsage(
                    finding,
                    "documentary",
                    undefined,
                    qualification.limitations,
                ).usage,
        ),
    ).toEqual(["verification_required", "verification_required"]);
    expect(
        validatePreparedEvidenceUse({
            qualification,
            roleAvailability,
            sourceTitle: "Architecture",
            passage: {
                order: 1,
                exactQuotation: "Storage and compute are separate.",
            },
            statement: "Storage and compute are separate.",
            classification: "Fact",
            relation: "supporting",
        }),
    ).toEqual({ allowed: false, reasonCode: "source_usage_restricted" });
});

test("an unresolved secondary-source financial premise cannot regain unrestricted use", () => {
    const finding = {
        role: "independent_analysis_primary" as const,
        kind: "reported_outcome" as const,
        summary: "FY2025 revenue was USD 22,500 million.",
        relevance: "A financial premise for the thesis.",
        scope: "Author-reported revenue; not verified against the issuer.",
        passages: [
            {
                passageKey: "p0",
                quotation: "FY2025 revenue was USD 22,500 million.",
            },
        ],
        period: "unspecified" as const,
        periodPassages: [],
        dependsOnFlaggedAssertion: false,
    };
    expect(
        sourceFindingUsage(finding, "documentary", "inconclusive"),
    ).toMatchObject({
        usage: "verification_required",
        reasonCodes: ["comparison_required"],
    });
    expect(
        sourceFindingUsage(finding, "documentary", "no_conflict_observed")
            .usage,
    ).toBe("documentary");
});
