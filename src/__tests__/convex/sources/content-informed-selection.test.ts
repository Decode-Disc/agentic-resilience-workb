import type { SourceQualification } from "@convex/domain/sourceQualification";
import {
    classifySourceCandidate,
    type SourceSelectionCandidate,
    sourceFindingUsage,
} from "@convex/domain/sourceSelectionPolicy";
import { expect, test } from "vitest";

const company = {
    cik: "1373715",
    legalName: "ServiceNow, Inc.",
    ticker: "NOW",
    websiteUrl: "https://servicenow.com",
};
const qualified = (
    overrides: Partial<SourceQualification> = {},
): SourceQualification => ({
    companyMatch: "subject",
    companyPassages: [{ passageKey: "p0", quotation: "ServiceNow" }],
    documentKind: "official_commercial_terms",
    reportingPeriodEnd: null,
    reportingPeriodPassages: [],
    findings: [
        {
            role: "official_commercial_terms",
            kind: "asserted_fact",
            summary: "Subscription conditions",
            passages: [
                { passageKey: "p1", quotation: "Subscription conditions" },
            ],
            period: "current",
            periodPassages: [
                { passageKey: "p1", quotation: "Current agreement" },
            ],
            dependsOnFlaggedAssertion: false,
        },
    ],
    limitations: [],
    ...overrides,
});
const candidate = (
    sourceId: string,
    result: SourceQualification,
    changes: Partial<SourceSelectionCandidate> = {},
): SourceSelectionCandidate => ({
    sourceId,
    canonicalUrl: `https://servicenow.com/legal/${sourceId}`,
    title: "Subscription agreement",
    origin: "exa",
    category: "official_commercial",
    createdAt: 1,
    inspection: {
        status: "qualified",
        qualification: result,
        readingCompleteness: "complete",
    },
    ...changes,
});

test("retains an analyst's SEC filing when an inspected filing already covers annual reporting", () => {
    const annual = (
        sourceId: string,
        accession: string,
        category: string,
        result: SourceQualification,
    ) =>
        candidate(sourceId, result, {
            canonicalUrl: `https://www.sec.gov/Archives/edgar/data/1373715/${accession}/annual.htm`,
            title: `${sourceId} annual report`,
            origin: "sec",
            category,
            secForm: "10-K",
            secAccessionNumber: accession,
        });
    const report = qualified({
        documentKind: "regulatory_annual",
        findings: [
            {
                role: "regulatory_annual",
                kind: "reported_outcome",
                summary: "Annual subscription revenue",
                passages: [
                    {
                        passageKey: "p1",
                        quotation: "Annual subscription revenue grew.",
                    },
                ],
                period: "current",
                periodPassages: [
                    { passageKey: "p1", quotation: "For the fiscal year" },
                ],
                dependsOnFlaggedAssertion: false,
            },
        ],
    });
    expect(
        classifySourceCandidate(
            annual("discovered", "000137371526000001", "regulatory", report),
            company,
        ),
    ).toMatchObject({
        eligibleCoverageRoles: ["regulatory_annual"],
    });
    expect(
        classifySourceCandidate(
            annual("manual", "000137371525000001", "analyst_supplied", {
                ...report,
                findings: [],
            }),
            company,
        ),
    ).toMatchObject({
        eligible: true,
        sourceFamily: "regulatory",
        authorityTier: "regulator_primary",
        documentKind: "regulatory_annual",
        eligibleCoverageRoles: [],
    });
});

test("establishes current commercial terms from inspected content", () => {
    expect(
        classifySourceCandidate(candidate("terms", qualified()), company),
    ).toMatchObject({
        eligibleCoverageRoles: ["official_commercial_terms"],
        roleAvailability: expect.arrayContaining([
            {
                role: "official_commercial_terms",
                state: "available",
                reasonCodes: [],
                usage: "documentary",
            },
        ]),
    });
});

test("isolates a contradictory contribution without losing a useful contribution in another passage", () => {
    const q = qualified({ documentKind: "official_product_documentation" });
    const original = q.findings[0];
    if (!original) throw new Error("Missing contribution fixture");
    q.findings[0] = {
        ...original,
        role: "official_product_platform",
        passages: [{ passageKey: "p1", quotation: "Documentation navigation" }],
    };
    q.findings.push({
        ...original,
        role: "official_product_integration",
        passages: [
            { passageKey: "p2", quotation: "The API supports webhooks." },
        ],
    });
    q.limitations.push({
        code: "no_substantive_content",
        explanation: "The cited portal passage contains only navigation.",
        passages: [{ passageKey: "p1", quotation: "Documentation navigation" }],
        scope: { kind: "passages", passageKeys: ["p1"], roles: null },
    });
    const item = classifySourceCandidate(candidate("mixed-portal", q), company);
    expect(item).toMatchObject({
        eligibleCoverageRoles: ["official_product_integration"],
        roleAvailability: expect.arrayContaining([
            expect.objectContaining({
                role: "official_product_platform",
                state: "not_established",
                usage: "blocked",
                reasonCodes: ["qualification_conflict"],
            }),
            expect.objectContaining({
                role: "official_product_integration",
                state: "available",
                usage: "documentary",
            }),
        ]),
    });
    expect(
        classifySourceCandidate(candidate("mixed-portal", q), company)
            .documentaryCoverageRoles,
    ).toEqual(["official_product_integration"]);
});

test("mixed content remains useful but does not grant documentary factual use", () => {
    const q = qualified({ documentKind: "investor_presentation" });
    for (const finding of q.findings) {
        finding.role = "investor_presentation";
        finding.kind = "mixed_or_uncertain";
    }
    expect(
        classifySourceCandidate(candidate("mixed-results", q), company),
    ).toMatchObject({
        eligibleCoverageRoles: [],
        roleAvailability: expect.arrayContaining([
            expect.objectContaining({
                role: "investor_presentation",
                state: "limited",
                usage: "verification_required",
            }),
        ]),
    });
});

test("retains narrow security information in product documentation without declaring full security coverage", () => {
    const q = qualified({ documentKind: "official_product_documentation" });
    for (const finding of q.findings)
        finding.role = "official_security_architecture";
    const result = classifySourceCandidate(
        candidate("platform-sheet", q),
        company,
    );
    expect(result).toMatchObject({
        eligibleCoverageRoles: [],
        roleAvailability: expect.arrayContaining([
            expect.objectContaining({
                role: "official_security_architecture",
                state: "limited",
                reasonCodes: ["document_scope_limited"],
                usage: "documentary",
            }),
        ]),
    });
});

test("historical terms remain useful but do not establish current terms", () => {
    const q = qualified();
    for (const finding of q.findings) finding.period = "historical";
    const result = classifySourceCandidate(candidate("old", q), company);
    expect(result).toMatchObject({
        eligibleCoverageRoles: [],
        roleAvailability: expect.arrayContaining([
            expect.objectContaining({
                role: "official_commercial_terms",
                state: "limited",
                usage: "historical_only",
            }),
        ]),
    });
});

test("useful adverse arguments remain visible but require comparison without publisher promotion", () => {
    const q = qualified({ documentKind: "independent_analysis" });
    for (const finding of q.findings) {
        finding.role = "counter_evidence_primary";
        finding.kind = "attributed_argument";
    }
    const result = classifySourceCandidate(
        candidate("adverse", q, {
            canonicalUrl: "https://research.example/research",
            category: "independent_analysis",
        }),
        company,
    );
    expect(result).toMatchObject({
        authorityTier: "unverified",
        companyLinkageBasis: "inspected_content",
        eligibleCoverageRoles: [],
        roleAvailability: expect.arrayContaining([
            expect.objectContaining({
                role: "counter_evidence_primary",
                state: "limited",
                reasonCodes: ["comparison_required"],
                usage: "verification_required",
            }),
        ]),
    });
});

test.each([
    "incidental_mention",
    "unrelated",
    "uncertain",
] as const)("%s does not acquire coverage from a plausible title", (companyMatch) => {
    const result = classifySourceCandidate(
        candidate("terms", qualified({ companyMatch })),
        company,
    );
    expect(result.eligibleCoverageRoles).toEqual([]);
});

test("product documentation cannot become commercial terms through a model role", () => {
    expect(
        classifySourceCandidate(
            candidate(
                "contracts-app",
                qualified({ documentKind: "official_product_documentation" }),
            ),
            company,
        ).eligibleCoverageRoles,
    ).toEqual([]);
});

test("an obsolete destination does not retain presentation coverage", () => {
    expect(
        classifySourceCandidate(
            candidate(
                "presentation",
                qualified({ documentKind: "search_or_index" }),
            ),
            company,
        ),
    ).toMatchObject({ eligibleCoverageRoles: [] });
});

test("unavailable and partial reading do not prove absence or relevance", () => {
    const unavailable = candidate("unread", qualified(), {
        inspection: {
            status: "unavailable",
            reasonCode: "retrieval_unavailable",
        },
    });
    expect(classifySourceCandidate(unavailable, company)).toMatchObject({
        eligibleCoverageRoles: [],
        inspectionStatus: "unavailable",
    });
    const partial = candidate("partial", qualified({ findings: [] }), {
        inspection: {
            status: "qualified",
            qualification: qualified({ findings: [] }),
            readingCompleteness: "partial",
        },
    });
    expect(classifySourceCandidate(partial, company).roleAvailability).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                state: "not_established",
                reasonCodes: ["partial_reading"],
            }),
        ]),
    );
});

test("a finding dependent on a flagged assertion cannot establish useful coverage", () => {
    const q = qualified();
    for (const finding of q.findings) finding.dependsOnFlaggedAssertion = true;
    expect(
        classifySourceCandidate(candidate("unsafe", q), company)
            .eligibleCoverageRoles,
    ).toEqual([]);
});

test("scopes restrictions by role and preserves the frozen policy of an approved legacy proposal", () => {
    const q = qualified();
    q.limitations.push({
        code: "no_substantive_content",
        explanation: "No product description.",
        passages: [],
        scope: { kind: "roles", roles: ["official_product_platform"] },
    });
    expect(
        classifySourceCandidate(candidate("terms", q), company)
            .eligibleCoverageRoles,
    ).toEqual(["official_commercial_terms"]);
    const limitation = q.limitations[0];
    const finding = q.findings[0];
    if (!limitation || !finding) throw new Error("Missing restriction fixture");
    q.limitations[0] = { ...limitation, scope: { kind: "document" } };
    expect(
        classifySourceCandidate(candidate("terms", q), company)
            .eligibleCoverageRoles,
    ).toEqual([]);
    q.limitations[0] = { ...limitation };
    delete q.limitations[0].scope;
    expect(
        sourceFindingUsage(finding, "documentary", undefined, q.limitations)
            .reasonCodes,
    ).toEqual(["qualification_scope_unknown"]);
    expect(
        sourceFindingUsage(
            finding,
            "documentary",
            undefined,
            q.limitations,
            "source-selection-v13",
        ).usage,
    ).toBe("documentary");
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
