import type { SourceQualification } from "@convex/domain/sourceQualification";
import {
    classifySourceCandidate,
    type SourceSelectionCandidate,
    sourceFindingUsage,
} from "@convex/domain/sourceSelectionPolicy";
import { validatePreparedEvidenceUse } from "@convex/domain/sourceUsage";
import { expect, test } from "vitest";

const companies = [
    {
        cik: "0001640147",
        legalName: "Snowflake Inc.",
        ticker: "SNOW",
        websiteUrl: "https://snowflake.com",
    },
    {
        cik: "0001045810",
        legalName: "NVIDIA Corporation",
        ticker: "NVDA",
        websiteUrl: "https://nvidia.com",
    },
] as const;

test.each([
    { cik: "0000796343", legalName: "Adobe Inc.", ticker: "ADBE" },
    { cik: "0001045810", legalName: "NVIDIA Corporation", ticker: "NVDA" },
])("retains a structurally identified unread annual source for $legalName without content coverage", (company) => {
    const candidate: SourceSelectionCandidate = {
        sourceId: "annual",
        origin: "sec",
        secForm: "10-K",
        category: "regulatory_annual",
        createdAt: 1,
        canonicalUrl: `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/annual.htm`,
        title: "Annual report",
        inspection: { status: "unavailable", reasonCode: "model_unavailable" },
    };
    const classified = classifySourceCandidate(candidate, company);
    expect(classified).toMatchObject({
        companyLinkageBasis: "structural",
        eligibleCoverageRoles: [],
        inspectionStatus: "unavailable",
    });
    expect(
        classified.roleAvailability?.every(
            (role) => role.state === "not_established",
        ),
    ).toBe(true);
});

test.each(
    companies,
)("keeps an unread analyst reference included for $legalName without granting coverage", (company) => {
    const candidate: SourceSelectionCandidate = {
        sourceId: "supplied-reference",
        canonicalUrl: `${company.websiteUrl}/legal/agreement`,
        title: "Agreement supplied by the analyst",
        origin: "analyst_url",
        category: "official_commercial",
        createdAt: 1,
        inspection: {
            status: "unavailable",
            reasonCode: "retrieval_unavailable",
        },
    };
    const classified = classifySourceCandidate(candidate, company);
    expect(classified).toMatchObject({
        eligibleCoverageRoles: [],
        inspectionStatus: "unavailable",
    });
});

test("partial reading preserves established identity but unrelated or index content cannot gain inclusion", () => {
    const company = companies[0];
    const qualification: SourceQualification = {
        companyMatch: "uncertain",
        companyPassages: [],
        documentKind: "unknown",
        reportingPeriodEnd: null,
        reportingPeriodPassages: [],
        findings: [],
        limitations: [],
    };
    const candidate: SourceSelectionCandidate = {
        sourceId: "platform",
        canonicalUrl: `${company.websiteUrl}/docs/platform`,
        title: "Platform architecture",
        category: "official_product",
        origin: "exa",
        createdAt: 1,
        inspection: {
            status: "qualified",
            qualification,
            readingCompleteness: "partial",
        },
    };
    const classify = () => classifySourceCandidate(candidate, company);
    expect(classify()).toMatchObject({
        eligibleCoverageRoles: [],
        inspectionStatus: "partial",
    });
    qualification.companyMatch = "unrelated";
    expect(classify().eligible).toBe(false);
    qualification.companyMatch = "subject";
    qualification.documentKind = "search_or_index";
    expect(classify().eligible).toBe(false);
});

test("preserves an independent documentary contribution beside a flagged passage", () => {
    const company = companies[0];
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

test.each(
    companies,
)("recognizes both covered needs in one included technical document for $legalName", (company) => {
    const roles = [
        "official_product_platform",
        "official_product_integration",
    ] as const;
    const qualification: SourceQualification = {
        companyMatch: "subject",
        companyPassages: [{ passageKey: "p0", quotation: company.legalName }],
        documentKind: "official_product_documentation",
        reportingPeriodEnd: null,
        reportingPeriodPassages: [],
        findings: roles.map((role, i) => ({
            role,
            kind: "asserted_fact" as const,
            summary: "Technical description",
            passages: [
                {
                    passageKey: `p${i + 1}`,
                    quotation: i
                        ? "The API integrates with other applications."
                        : "The platform separates storage and compute.",
                },
            ],
            period: "current" as const,
            periodPassages: [],
            dependsOnFlaggedAssertion: false,
        })),
        limitations: [],
    };
    const classified = classifySourceCandidate(
        {
            sourceId: "platform",
            canonicalUrl: `${company.websiteUrl}/docs/platform`,
            title: "Platform and API",
            origin: "exa",
            category: "official_product",
            createdAt: 1,
            inspection: {
                status: "qualified",
                qualification,
                readingCompleteness: "complete",
            },
        },
        company,
    );
    expect(classified.documentaryCoverageRoles).toEqual(
        expect.arrayContaining([...roles]),
    );
    expect(classified.eligibleCoverageRoles).toEqual(
        expect.arrayContaining([...roles]),
    );
});

test("treats an investor relations subdomain as company-authored for the saved website", () => {
    const classified = classifySourceCandidate(
        {
            sourceId: "investor-results",
            canonicalUrl:
                "https://investor.nvidia.com/financial-info/quarterly-results/default.aspx",
            title: "Quarterly results",
            origin: "exa",
            category: "investor_results",
            createdAt: 1,
        },
        {
            cik: "0001045810",
            legalName: "NVIDIA Corporation",
            ticker: "NVDA",
            websiteUrl: "https://www.nvidia.com/",
        },
    );

    expect(classified.authorityTier).toBe("company_primary");
});

test("treats a regional official website listed by Wikidata as company-authored", () => {
    const classified = classifySourceCandidate(
        {
            sourceId: "regional-results",
            canonicalUrl:
                "https://www.nvidia.cn/financial-info/quarterly-results/",
            title: "Quarterly results",
            origin: "exa",
            category: "investor_results",
            createdAt: 1,
        },
        {
            cik: "0001045810",
            legalName: "NVIDIA Corporation",
            ticker: "NVDA",
            websiteUrl: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.cn"],
        },
    );

    expect(classified.authorityTier).toBe("company_primary");
});

test("does not treat another national domain as company-authored", () => {
    const classified = classifySourceCandidate(
        {
            sourceId: "unrelated-regional",
            canonicalUrl: "https://www.example.cn/docs/product",
            title: "Product documentation",
            origin: "exa",
            category: "official_product",
            createdAt: 1,
        },
        {
            cik: "0001045810",
            legalName: "NVIDIA Corporation",
            ticker: "NVDA",
            websiteUrl: "https://www.nvidia.com/",
            additionalWebsiteHosts: ["nvidia.cn"],
        },
    );

    expect(classified.authorityTier).toBe("unverified");
});

test.each([
    {
        cik: "0000796343",
        legalName: "Adobe Inc.",
        ticker: "ADBE",
        websiteUrl: "https://adobe.com",
    },
    {
        cik: "0001535527",
        legalName: "CrowdStrike Holdings, Inc.",
        ticker: "CRWD",
        websiteUrl: "https://crowdstrike.com",
    },
])("retains two qualified reporting periods for $legalName", (company) => {
    const candidates: SourceSelectionCandidate[] = [
        "2026-03-31",
        "2026-06-30",
    ].map((period, index) => {
        const qualification: SourceQualification = {
            companyMatch: "subject",
            companyPassages: [
                { passageKey: "p0", quotation: company.legalName },
            ],
            documentKind: "regulatory_interim",
            reportingPeriodEnd: period,
            reportingPeriodPassages: [{ passageKey: "p1", quotation: period }],
            findings: [
                {
                    role: "regulatory_interim",
                    kind: "reported_outcome",
                    summary: "Quarterly results",
                    passages: [
                        { passageKey: "p2", quotation: "Quarterly results" },
                    ],
                    period: "current",
                    periodPassages: [{ passageKey: "p1", quotation: period }],
                    dependsOnFlaggedAssertion: false,
                },
            ],
            limitations: [],
        };
        return {
            sourceId: `quarter-${index + 1}`,
            canonicalUrl: `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/quarter-${index + 1}.htm`,
            title: "Quarterly report",
            origin: "sec",
            secForm: "10-Q",
            category: "regulatory_interim",
            publishedAt: Date.UTC(2026, 6, index + 1),
            createdAt: 1,
            inspection: {
                status: "qualified" as const,
                qualification,
                readingCompleteness: "complete" as const,
            },
        };
    });
    const classified = candidates.map((candidate) =>
        classifySourceCandidate(candidate, company),
    );
    expect(
        classified
            .filter((candidate) => candidate.eligible)
            .map((candidate) => candidate.sourceId)
            .sort(),
    ).toEqual(["quarter-1", "quarter-2"]);
    for (const candidate of classified)
        expect(candidate.eligibleCoverageRoles).toContain("regulatory_interim");
});
