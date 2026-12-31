import { Badge } from "@/components/ui/badge";
import type {
    ReaderContribution,
    ReaderObservedLink,
    ReaderPage,
    ReadingState,
    SourceReaderListItem,
} from "@/components/workbench-ui";
import { ClaimGlyph, controlLabels } from "@/components/workbench-ui/glyphs";
import type { ReaderProducer } from "@/components/workbench-ui/source-reader";
import type { SourcesPreparationView } from "@/components/workspace/sources/sources-screens";
import {
    documentaryKinds,
    sourcesMatrixRow,
    sourcesReaderDocument,
} from "@/lib/presentation/sources";
import { readerContributions, readerPages } from "./fixture-data";
import { dossierOverview, dossierRows } from "./sources-dossier-fixture";

/** Illustrative CCC preparation; no source was collected or read for this preview. */
export const preparationView: SourcesPreparationView = {
    summary:
        "29 documents retained across 8 documentary needs. 1 need found no usable public document. 1 prepared need records a gap. 1 need has no material: its work was not carried out.",
    notice: {
        title: "The Source researcher stopped before finishing",
        reasons: [
            "Its time window ended.",
            "You chose to use what was prepared.",
        ],
    },
    description:
        "A shared foundation plus searches aimed at Q1–Q4. Each document is collected once and reused by every question.",
    collect: {
        searchResults: 47,
        reused: 8,
        families: [
            { id: "sec", label: "SEC filings", outcome: "found" },
            { id: "ir", label: "Investor relations, calls", outcome: "found" },
            { id: "analyst", label: "Analyst coverage", outcome: "none" },
            { id: "patent", label: "Patent register", outcome: "unavailable" },
        ],
        note: "6 duplicates folded · different URLs ≠ independent",
    },
    reading: {
        captured: 38,
        passages: 112,
        full: 31,
        partial: 5,
        unavailable: 2,
        controls: {
            supported: 24,
            conflict: 2,
            notEstablished: 6,
            unperformed: 1,
        },
        note: "Document text is read as data, never as instructions",
    },
    organize: {
        selected: 29,
        context: 9,
        uses: [
            {
                id: "primary",
                role: "primary",
                text: "Filings and calls carry Q1–Q3",
            },
            {
                id: "opposing",
                role: "opposing",
                text: "4 documents kept on purpose",
            },
            {
                id: "excluded",
                role: "excluded",
                text: "9, each with its reason",
            },
        ],
        handoff: "Handed to Investigation with restrictions attached",
    },
    // Illustrative links from the analyst's message; an unread page is shown by its address.
    unopenedSupplied: [
        {
            sourceId: "supplied-guide",
            title: "example.com/developers/claims-platform/integration-guide/photo-estimating/partner-assignment-rules?version=2026-12",
            url: "https://example.com/developers/claims-platform/integration-guide/photo-estimating/partner-assignment-rules?version=2026-12",
        },
        {
            sourceId: "supplied-terms",
            title: "Partner terms of service",
            url: "https://example.com/partner-terms",
            detail: "Could not be read",
        },
    ],
    // Illustrative unread results; full dates read in UTC from the stored calendar date, as the live list shows them.
    unreadDocuments: [
        {
            sourceId: "unread-10-k",
            title: "Form 10-K · FY2025",
            url: "https://www.sec.gov/",
            detail: "Sep 11, 2026",
        },
        {
            sourceId: "unread-10-q",
            title: "Form 10-Q · Q2 2026",
            url: "https://www.sec.gov/",
            detail: "Dec 4, 2026",
        },
        {
            sourceId: "unread-long",
            title: "Annual report of the national association of mutual insurance companies on claims coordination platforms, volume two: governance and technology",
            url: "https://example.com/insurer-association-annual-report",
            detail: "Jun 18, 2026",
        },
        {
            sourceId: "unread-letter",
            title: "Shareholder letter · 2025",
            url: "https://example.com/shareholder-letter",
        },
        {
            sourceId: "unread-deck",
            title: "Investor day 2025 · platform appendix",
            url: "https://example.com/investor-day-appendix",
            detail: "May 7, 2025",
        },
    ],
    questions: [
        {
            id: "q1",
            label: "Q1",
            question: "Does CCC control coordination?",
        },
        {
            id: "q2",
            label: "Q2",
            question: "Is its operational context durable?",
        },
        {
            id: "q3",
            label: "Q3",
            question: "Could core platforms replace it?",
        },
        {
            id: "q4",
            label: "Q4",
            question: "Could an agent bypass it?",
        },
    ],
    needs: [
        {
            id: "workflow",
            label: "Where the platform sits in the claims workflow",
            questions: ["q1", "q2"],
            outcome: "prepared",
            documents: 9,
            contributions: 21,
        },
        {
            id: "assignment",
            label: "Who sets assignment rules",
            questions: ["q1"],
            outcome: "prepared",
            documents: 3,
            contributions: 6,
            sources: [
                {
                    id: "10-k",
                    title: "Form 10-K · FY2025",
                    meta: "4 contributions",
                    reading: "full",
                },
                {
                    id: "q2-call",
                    title: "CCC Intelligent Solutions second quarter 2025 earnings call: prepared remarks and analyst questions on claims routing",
                    meta: "1 contribution",
                    reading: "partial",
                },
                {
                    id: "10-q",
                    title: "Form 10-Q · Q2 2025",
                    meta: "1 contribution",
                    reading: "full",
                },
            ],
            flag: (
                <Badge tone="counter">
                    <ClaimGlyph kind="counter" />1 contradicted
                </Badge>
            ),
            detail: "The 10-K and the Q2 call cover the same period but define assignment differently; both are kept with attribution.",
        },
        {
            id: "dependence",
            label: "How far insurers depend on platform-run steps",
            questions: ["q2"],
            outcome: "prepared",
            documents: 5,
            contributions: 9,
            incomplete: true,
            stillMissing: {
                points: [
                    {
                        missing: "An account from an insurer.",
                        detail: "Only the company's own filings describe these steps.",
                    },
                    {
                        missing:
                            "The share of claims that never leaves the platform.",
                        detail: null,
                    },
                ],
            },
        },
        {
            id: "access",
            label: "Third-party access to claims data",
            questions: ["q3", "q4"],
            outcome: "prepared",
            documents: 3,
            contributions: 4,
        },
        {
            id: "switching",
            label: "Switching terms between platforms",
            questions: ["q3"],
            outcome: "gap",
            stillMissing: {
                statement:
                    "Three searches completed; no public document states these terms.",
            },
        },
        {
            id: "deck",
            label: "Platform plans beyond the investor-day deck",
            questions: ["q3", "q4"],
            outcome: "prepared",
            documents: 1,
            incomplete: true,
            detail: "Reading stopped at slide 40; absence beyond it is not established.",
        },
        {
            id: "patent",
            label: "Patent coverage of claim routing",
            questions: ["q4"],
            outcome: "unperformed",
            detail: "The patent register was unreachable. A failed capture does not make it irrelevant.",
        },
        {
            id: "context",
            label: "Company context: segments, periods and filings",
            questions: [],
            outcome: "prepared",
            documents: 5,
            contributions: 8,
        },
    ],
};

export interface IllustrativeSource {
    id: string;
    docType: string;
    title: string;
    reading: ReadingState;
    document: {
        meta: string;
        pages: readonly ReaderPage[];
        contributionLabel: string;
        publication?: string;
        producer?: ReaderProducer;
        contributions: readonly ReaderContribution[];
        observedLinks?: readonly ReaderObservedLink[];
        originalHref?: string;
    };
}

/** Full question text by label, for every place the screens show Q1, Q2… */
export const readerQuestionTexts: Readonly<Record<string, string>> = {
    Q1: "Does CCC control coordination?",
    Q2: "Is its operational context durable?",
    Q3: "Could core platforms replace it?",
    Q4: "Could an agent bypass it?",
};

function source({
    meta,
    reading = "full",
    document,
    ...spec
}: Pick<IllustrativeSource, "id" | "docType" | "title"> & {
    meta: string;
    reading?: ReadingState;
    document?: Partial<IllustrativeSource["document"]>;
}): IllustrativeSource {
    return {
        ...spec,
        reading,
        document: {
            meta,
            pages: [],
            contributionLabel: `${meta} · ${spec.title}`,
            contributions: [],
            ...document,
        },
    };
}

const annualContributionLabels: Readonly<Record<string, string>> = {
    p3: documentaryKinds.asserted_fact.label,
    p4: documentaryKinds.asserted_fact.label,
    p5: documentaryKinds.forecast.label,
};

const annualReport = source({
    id: "10-k",
    docType: "10-K",
    title: "Form 10-K · FY2025",
    meta: "sec.gov · annual report · FY2025",
    document: {
        meta: "sec.gov · capture v1 · complete capture · 142 pages",
        pages: readerPages.map((page) =>
            page.id === "p8"
                ? {
                      ...page,
                      heading: "Overview",
                      passages: [
                          {
                              id: "intro",
                              quiet: true,
                              text: "[Illustrative excerpt] The company describes a platform that connects insurers, repair facilities and other participants across the auto claims lifecycle.",
                          },
                          ...page.passages,
                      ],
                  }
                : page,
        ),
        contributionLabel: "Company-authored · annual report · FY2025",
        contributions: readerContributions.map((contribution) => {
            const label =
                contribution.target &&
                annualContributionLabels[contribution.target.passageId];
            if (!label)
                throw new Error(
                    `Missing documentary kind for illustrative contribution ${contribution.id}`,
                );
            return { ...contribution, label };
        }),
        observedLinks: [
            {
                id: "deck",
                label: "Investor day 2025 deck",
                url: "https://company.example/investors/investor-day-2025.pdf",
                captured: true,
                meta: "captured",
            },
            {
                id: "guide",
                url: "https://company.example/developers/integration-guide",
                captured: false,
                meta: "link seen, not read",
            },
            {
                id: "archive",
                label: "Filing archive",
                url: `https://company.example/archive/${"annual-report-and-exhibits".repeat(20)}?format=html`,
                captured: false,
                meta: "link seen, not read",
            },
        ],
        originalHref: "https://www.sec.gov/",
    },
});

/** The documents of the reader list; a few carry excerpts. */
const readerSources: readonly IllustrativeSource[] = [
    annualReport,
    source({
        id: "q2-call",
        docType: "CALL",
        title: "Q2 2025 earnings call",
        meta: "investor relations · transcript",
        document: {
            meta: "investor relations · capture v1 · complete capture · transcript",
            pages: [
                {
                    id: "remarks",
                    label: "Prepared remarks",
                    section: "Management remarks",
                    passages: [
                        {
                            id: "routing",
                            highlight: "contradicted",
                            text: "[Illustrative excerpt] Our platform recommends where each claim should be repaired.",
                        },
                        {
                            id: "context",
                            quiet: true,
                            text: "[Illustrative excerpt] Management statements are attributed and never read as independent confirmation.",
                        },
                    ],
                },
            ],
            contributionLabel: "Company-authored · earnings call · Q2 2025",
            contributions: [
                {
                    id: "routing",
                    kind: "fact",
                    contradicted: true,
                    label: documentaryKinds.asserted_fact.label,
                    meta: "Prepared remarks",
                    questions: ["Q1"],
                    target: { pageId: "remarks", passageId: "routing" },
                    status: (
                        <Badge tone="counter">
                            <ClaimGlyph kind="counter" />
                            {controlLabels.conflict}
                        </Badge>
                    ),
                    text: "Management describes CCC-recommended routing.",
                    note: "The 10-K describes insurer-set rules. Periods match; definitions differ.",
                },
            ],
        },
    }),
    source({
        id: "investor-day",
        docType: "DECK",
        title: "Investor day 2025",
        meta: "investor relations · presentation",
        reading: "partial",
        document: {
            meta: "investor relations · capture v1 · partial reading · to slide 40",
            pages: [
                {
                    id: "slide-40",
                    label: "slide 40",
                    section: "Network",
                    passages: [
                        {
                            id: "last",
                            quiet: true,
                            text: "[Illustrative excerpt] Reading stopped at this slide. Later slides were not consulted.",
                        },
                    ],
                },
            ],
            contributionLabel: "Company-authored · presentation · 2025",
        },
    }),
    source({
        id: "10-q",
        docType: "10-Q",
        title: "Form 10-Q · Q2 2025",
        meta: "sec.gov · quarterly report",
        document: {
            contributionLabel: "Company-authored · quarterly report · Q2 2025",
            originalHref: "https://www.sec.gov/",
        },
    }),
    source({
        id: "integrations",
        docType: "WEB",
        title: "Insurer integrations · index page",
        meta: "company site · 6 links observed",
        document: {
            meta: "company site · capture v1 · complete capture · links only",
            contributionLabel: "Company-authored · index page",
        },
    }),
];

const republishedPassage =
    "[Illustrative excerpt] This article was first published by Claims Journal Daily and appears here with permission. Two insurers are testing agents that read photos and draft the repair estimate.";

/** The document a table row opens; one outside the reader list follows the app's own rules for its header. */
export function illustrativeSource(id: string): IllustrativeSource {
    const listed = readerSources.find((item) => item.id === id);
    if (listed) return listed;
    const row = dossierRows.find((item) => item.sourceId === id);
    if (!row) return annualReport;
    const republished = id === "ai-claims";
    const { title, ...document } = sourcesReaderDocument(
        {
            source: row,
            ...(republished ? { producerPassage: republishedPassage } : {}),
            capture: null,
            excerpts: republished ? "opening" : "none",
            sections: republished
                ? [
                      {
                          id: "opening",
                          passages: [
                              { order: 1, quotation: republishedPassage },
                          ],
                      },
                  ]
                : [],
            contributions: [],
            observedLinks: [],
            historyStatus: "available",
        },
        undefined,
    );
    return {
        id,
        docType: sourcesMatrixRow(row, dossierOverview).docType,
        title,
        reading: "full",
        document,
    };
}

const listItem = (
    id: string,
    meta: string,
    title?: string,
    metaTone?: "counter",
): SourceReaderListItem => {
    const listed = illustrativeSource(id);
    return {
        id,
        docType: listed.docType,
        title: title ?? listed.title,
        meta,
        metaTone,
        ...(metaTone === "counter" ? { conflicts: 1 } : {}),
        reading: listed.reading,
    };
};

export const readerSourceGroups = [
    {
        id: "filings",
        label: "Filings",
        items: [
            listItem("10-k", "18 contributions"),
            listItem("10-q", "6 contributions"),
        ],
    },
    {
        id: "calls",
        label: "Calls and investor",
        items: [
            listItem("q2-call", "1 contradicted", undefined, "counter"),
            listItem("investor-day", "partial capture"),
        ],
    },
    {
        id: "third-party",
        label: "Third-party",
        items: [listItem("trade-press", "3 contributions")],
    },
    {
        id: "context",
        label: "Context",
        items: [
            listItem(
                "integrations",
                "links only",
                "Insurer integrations index",
            ),
        ],
    },
];
